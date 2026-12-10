-- =====================================================================
-- MIRI — error_logs for every part: backend, frontend, AI
-- Save as: database/supabase/migrations/<timestamp>_error_logs_source.sql
--
-- 1) source column: which part of the app reported the failure.
--    Existing rows and existing calls default to 'backend'.
-- 2) Two stages for app-side failures: 'app' (error the app caught itself,
--    e.g. scan or save failed on screen) and 'network' (request did not go through).
-- 3) log_error gets an optional last parameter p_source (default 'backend').
--    Existing backend calls keep working unchanged, so db_contract_version stays 2.
--
-- Limits (by design): a log needs a signed-in user (anonymous is fine).
-- Crashes before sign-in, offline errors and app crashes that kill the app
-- before the call is sent cannot be logged here — use a crash reporter for those.
-- =====================================================================

-- 1) source column
alter table public.error_logs
  add column source text not null default 'backend';

alter table public.error_logs
  add constraint error_logs_source_check
  check (source in ('backend', 'frontend', 'ai'));

-- 2) wider stage list
alter table public.error_logs drop constraint error_logs_stage_check;
alter table public.error_logs
  add constraint error_logs_stage_check
  check (stage in ('ocr', 'vocab_llm', 'text_llm', 'meaning_check', 'db_save', 'app', 'network', 'other'));

-- the team mostly reads "recent failures of one part"
create index error_logs_source_created_idx on public.error_logs (source, created_at desc);

-- 3) log_error with p_source (old signature removed, new one is a superset)
drop function public.log_error(text, text, text, uuid, text, text, jsonb);

create function public.log_error(
  p_stage           text,
  p_error_code      text,
  p_error_message   text  default null,
  p_page_id         uuid  default null,
  p_llm_model       text  default null,
  p_prompt_version  text  default null,
  p_details         jsonb default '{}'::jsonb,
  p_source          text  default 'backend'
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid      uuid := public.require_user();
  v_source   text := coalesce(p_source, 'backend');
  v_details  jsonb := coalesce(p_details, '{}'::jsonb);
  v_id       bigint;
begin
  if v_source not in ('backend', 'frontend', 'ai') then
    raise exception 'INVALID_LOG' using detail = 'source must be backend, frontend or ai.';
  end if;
  if p_stage is null
     or p_stage not in ('ocr', 'vocab_llm', 'text_llm', 'meaning_check', 'db_save', 'app', 'network', 'other') then
    raise exception 'INVALID_LOG'
      using detail = 'stage must be ocr, vocab_llm, text_llm, meaning_check, db_save, app, network or other.';
  end if;
  if coalesce(btrim(p_error_code), '') = '' or length(btrim(p_error_code)) > 100 then
    raise exception 'INVALID_LOG' using detail = 'error_code is required (max 100 chars).';
  end if;
  if p_page_id is not null
     and not exists (select 1 from public.source_pages sp where sp.id = p_page_id and sp.user_id = v_uid) then
    raise exception 'PAGE_NOT_FOUND' using hint = 'page_id does not exist or belongs to another user.';
  end if;

  -- rate limit: max 30 logs per user per minute (all sources together), extra calls dropped silently
  if (select count(*) from public.error_logs e
       where e.user_id = v_uid and e.created_at > now() - interval '1 minute') >= 30 then
    return null;
  end if;

  if jsonb_typeof(v_details) <> 'object' or octet_length(v_details::text) > 20000 then
    v_details := jsonb_build_object('details_dropped', true);
  end if;

  insert into public.error_logs
    (user_id, page_id, source, stage, error_code, error_message, llm_model, prompt_version, details)
  values
    (v_uid, p_page_id, v_source, p_stage, btrim(p_error_code), left(p_error_message, 2000),
     left(nullif(btrim(p_llm_model), ''), 200), left(nullif(btrim(p_prompt_version), ''), 200), v_details)
  returning id into v_id;

  return v_id;
end;
$$;

revoke all on function public.log_error(text, text, text, uuid, text, text, jsonb, text) from public, anon;
grant execute on function public.log_error(text, text, text, uuid, text, text, jsonb, text) to authenticated;