-- =====================================================================
-- MIRI — translation & summary storage (page-level)
-- Save as: database/supabase/migrations/<timestamp>_page_text_results.sql
--
-- Translation and summary belong to the PAGE, not to a vocabulary list:
-- they depend on page text + meaning language, not on level / word count.
-- Stored per user (same trust model as rpc_hardening: users can call RPCs
-- directly, so one user's submitted result is never shown to another user).
--
-- Saved so that reopening a saved list needs NO new LLM call.
-- Only successful results are stored (status ok / needs_review), never errors.
-- AI format: ai/text_tools.py (schema miri-text-1.0, prompt miri-text-1.0.0)
-- =====================================================================

create table public.page_text_results (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null references public.profiles (id) on delete cascade,
  page_id          uuid not null,
  target_language  text not null,                 -- language of translation/summary (= meaning_language)
  task             text not null,                 -- translate / summarize / both
  llm_model        text not null,
  prompt_version   text not null,
  translation      text,                          -- full translation (translate / both)
  summary          text,                          -- summary text (summarize / both)
  details          jsonb not null default '{}'::jsonb,  -- translation_segments, summary_points, warnings ...
  status           text not null,                 -- ok / needs_review
  created_at       timestamptz not null default now(),

  constraint page_text_results_page_owner_fkey
    foreign key (page_id, user_id) references public.source_pages (id, user_id) on delete cascade,
  constraint page_text_results_target_language_check
    check (target_language in ('en', 'ko', 'ja')),
  constraint page_text_results_task_check
    check (task in ('translate', 'summarize', 'both')),
  constraint page_text_results_model_check
    check (length(btrim(llm_model)) between 1 and 200 and length(btrim(prompt_version)) between 1 and 200),
  constraint page_text_results_status_check
    check (status in ('ok', 'needs_review')),
  constraint page_text_results_details_check
    check (jsonb_typeof(details) = 'object'),
  -- the content must match the task
  constraint page_text_results_content_check check (
    (task = 'translate' and translation is not null and summary is null) or
    (task = 'summarize' and summary is not null and translation is null) or
    (task = 'both'      and translation is not null and summary is not null)
  ),
  -- cache key: same page + language + task + model + prompt => reuse, no LLM call
  constraint page_text_results_cache_key
    unique (page_id, target_language, task, llm_model, prompt_version)
);

create index page_text_results_user_page_idx on public.page_text_results (user_id, page_id, created_at desc);

alter table public.page_text_results enable row level security;

-- read own rows (app shows translation/summary when reopening a list); writes via RPC only
create policy page_text_results_select_own on public.page_text_results
  for select to authenticated using (user_id = (select auth.uid()));

revoke all on public.page_text_results from public, anon, authenticated;
grant select on public.page_text_results to authenticated;


-- ---------------------------------------------------------------------
-- Internal: resolve + validate target language (explicit > profile > ko)
-- ---------------------------------------------------------------------
create function public.resolve_target_language(p_uid uuid, p_target_language text)
returns text
language plpgsql
stable
set search_path = ''
as $$
declare
  v_lang text;
begin
  select coalesce(p_target_language, pr.meaning_language, 'ko') into v_lang
  from (select 1) one left join public.profiles pr on pr.id = p_uid;
  if v_lang not in ('en', 'ko', 'ja') then
    raise exception 'INVALID_SETTINGS';
  end if;
  return v_lang;
end;
$$;

revoke all on function public.resolve_target_language(uuid, text) from public, anon, authenticated;


-- ---------------------------------------------------------------------
-- get_cached_text_result — call BEFORE the translation/summary LLM call
--   Always 1 row. cache_hit = true -> use the stored result, skip the LLM.
-- ---------------------------------------------------------------------
create function public.get_cached_text_result(
  p_page_id          uuid,
  p_task             text,
  p_llm_model        text,
  p_prompt_version   text,
  p_target_language  text default null
)
returns table (
  cache_hit        boolean,
  result_id        uuid,
  translation      text,
  summary          text,
  details          jsonb,
  status           text,
  target_language  text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := public.require_user();
  v_lang  text;
  v_row   public.page_text_results%rowtype;
begin
  if not exists (select 1 from public.source_pages sp where sp.id = p_page_id and sp.user_id = v_uid) then
    raise exception 'PAGE_NOT_FOUND' using hint = 'page_id does not exist or belongs to another user.';
  end if;
  if p_task is null or p_task not in ('translate', 'summarize', 'both') then
    raise exception 'INVALID_TASK';
  end if;
  if coalesce(btrim(p_llm_model), '') = '' or coalesce(btrim(p_prompt_version), '') = ''
     or length(p_llm_model) > 200 or length(p_prompt_version) > 200 then
    raise exception 'MISSING_MODEL_INFO';
  end if;

  v_lang := public.resolve_target_language(v_uid, p_target_language);

  select * into v_row from public.page_text_results r
   where r.user_id = v_uid and r.page_id = p_page_id and r.target_language = v_lang
     and r.task = p_task and r.llm_model = p_llm_model and r.prompt_version = p_prompt_version;

  return query select v_row.id is not null, v_row.id, v_row.translation, v_row.summary,
                      v_row.details, v_row.status, v_lang;
end;
$$;


-- ---------------------------------------------------------------------
-- save_text_result — call AFTER a successful translation/summary LLM call
--   Only ok / needs_review are accepted. Do NOT call on errors.
--   Same page + language + task + model + prompt already saved
--   => returns the existing row (is_new = false), nothing overwritten.
-- ---------------------------------------------------------------------
create function public.save_text_result(
  p_page_id          uuid,
  p_task             text,
  p_llm_model        text,
  p_prompt_version   text,
  p_status           text,
  p_translation      text  default null,
  p_summary          text  default null,
  p_details          jsonb default '{}'::jsonb,
  p_target_language  text  default null
)
returns table (
  result_id  uuid,
  is_new     boolean
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := public.require_user();
  v_lang  text;
  v_tr    text := nullif(btrim(p_translation), '');
  v_sum   text := nullif(btrim(p_summary), '');
  v_id    uuid;
begin
  if not exists (select 1 from public.source_pages sp where sp.id = p_page_id and sp.user_id = v_uid) then
    raise exception 'PAGE_NOT_FOUND' using hint = 'page_id does not exist or belongs to another user.';
  end if;
  if p_task is null or p_task not in ('translate', 'summarize', 'both') then
    raise exception 'INVALID_TASK';
  end if;
  if coalesce(btrim(p_llm_model), '') = '' or coalesce(btrim(p_prompt_version), '') = ''
     or length(p_llm_model) > 200 or length(p_prompt_version) > 200 then
    raise exception 'MISSING_MODEL_INFO';
  end if;
  if p_status is null or p_status not in ('ok', 'needs_review') then
    raise exception 'INVALID_STATUS' using hint = 'Only ok or needs_review results are stored; never store errors.';
  end if;

  -- content must match the task; extra content is rejected, not silently dropped
  if (p_task in ('translate', 'both') and v_tr is null)
     or (p_task in ('summarize', 'both') and v_sum is null)
     or (p_task = 'translate' and v_sum is not null)
     or (p_task = 'summarize' and v_tr is not null) then
    raise exception 'INVALID_TEXT_RESULT'
      using detail = 'translate needs translation only, summarize needs summary only, both needs both.';
  end if;
  if coalesce(length(v_tr), 0) > 60000 or coalesce(length(v_sum), 0) > 10000 then
    raise exception 'INVALID_TEXT_RESULT' using detail = 'translation max 60,000 chars, summary max 10,000 chars.';
  end if;
  if p_details is null or jsonb_typeof(p_details) <> 'object' or octet_length(p_details::text) > 500000 then
    raise exception 'INVALID_TEXT_RESULT' using detail = 'details must be a JSON object under 500 KB.';
  end if;

  v_lang := public.resolve_target_language(v_uid, p_target_language);

  insert into public.page_text_results
    (user_id, page_id, target_language, task, llm_model, prompt_version, translation, summary, details, status)
  values
    (v_uid, p_page_id, v_lang, p_task, p_llm_model, p_prompt_version, v_tr, v_sum, p_details, p_status)
  on conflict on constraint page_text_results_cache_key do nothing
  returning id into v_id;

  if v_id is not null then
    return query select v_id, true;
    return;
  end if;

  select r.id into v_id from public.page_text_results r
   where r.page_id = p_page_id and r.target_language = v_lang and r.task = p_task
     and r.llm_model = p_llm_model and r.prompt_version = p_prompt_version;
  return query select v_id, false;
end;
$$;

revoke all on function public.get_cached_text_result(uuid, text, text, text, text) from public, anon;
revoke all on function public.save_text_result(uuid, text, text, text, text, text, text, jsonb, text) from public, anon;
grant execute on function public.get_cached_text_result(uuid, text, text, text, text) to authenticated;
grant execute on function public.save_text_result(uuid, text, text, text, text, text, text, jsonb, text) to authenticated;