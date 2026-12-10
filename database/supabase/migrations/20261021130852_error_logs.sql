-- =====================================================================
-- MIRI — failure log (OCR / LLM / meaning check / DB save)
-- Save as: database/supabase/migrations/<timestamp>_error_logs.sql
--
-- One row per FAILED step of the pipeline. Successes are not logged.
-- Purpose: the team can see what fails, how often, and with which model,
-- by reading the table in the Supabase dashboard (Table Editor / SQL Editor).
--
-- How the backend writes a row:
--   A failing RPC rolls back its whole transaction, so it can never log its
--   own failure. The backend catches the error and THEN calls log_error()
--   as a separate request. log_error itself should be called inside
--   try/except: a failed log must never break the user's request.
--
-- Privacy: never put page text, translations or LLM output in the message
-- or details. Only the error code, a short message and technical facts
-- (HTTP status, retry count, duration...).
--
-- Users cannot read this table (RLS on, no policy). Only the team reads it
-- through the dashboard. Writes go through log_error() only.
-- =====================================================================

create table public.error_logs (
  id              bigint generated always as identity primary key,
  user_id         uuid not null references public.profiles (id) on delete cascade,
  page_id         uuid references public.source_pages (id) on delete set null,
  stage           text not null,           -- where it failed (see check below)
  error_code      text not null,           -- short code, e.g. TIMEOUT, INVALID_JSON, PAGE_NOT_FOUND
  error_message   text,                    -- short human-readable message (max 2,000 chars)
  llm_model       text,                    -- model used, if the step called an LLM
  prompt_version  text,
  details         jsonb not null default '{}'::jsonb,  -- e.g. {"http_status":429,"retry":2,"duration_ms":30000}
  created_at      timestamptz not null default now(),

  constraint error_logs_stage_check
    check (stage in ('ocr', 'vocab_llm', 'text_llm', 'meaning_check', 'db_save', 'other')),
  constraint error_logs_code_check
    check (length(btrim(error_code)) between 1 and 100),
  constraint error_logs_message_check
    check (error_message is null or length(error_message) <= 2000),
  constraint error_logs_model_check
    check ((llm_model is null or length(llm_model) <= 200)
       and (prompt_version is null or length(prompt_version) <= 200)),
  constraint error_logs_details_check
    check (jsonb_typeof(details) = 'object' and octet_length(details::text) <= 20000)
);

create index error_logs_user_created_idx on public.error_logs (user_id, created_at desc);
create index error_logs_page_idx         on public.error_logs (page_id);
create index error_logs_created_idx      on public.error_logs (created_at desc);

alter table public.error_logs enable row level security;
-- no policy on purpose: app users cannot read or write the table directly
revoke all on public.error_logs from public, anon, authenticated;


-- ---------------------------------------------------------------------
-- log_error — call AFTER a step fails (separate request, inside try/except)
--   Returns the new log id, or NULL when the user already wrote 30 logs in
--   the last minute (protects the table from a loop or a spamming client).
--   Invalid stage / code -> INVALID_LOG. Long message / details are cut, not rejected.
--   page_id is optional; if given it must be the caller's own page.
-- ---------------------------------------------------------------------
create function public.log_error(
  p_stage           text,
  p_error_code      text,
  p_error_message   text  default null,
  p_page_id         uuid  default null,
  p_llm_model       text  default null,
  p_prompt_version  text  default null,
  p_details         jsonb default '{}'::jsonb
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid      uuid := public.require_user();
  v_details  jsonb := coalesce(p_details, '{}'::jsonb);
  v_id       bigint;
begin
  if p_stage is null or p_stage not in ('ocr', 'vocab_llm', 'text_llm', 'meaning_check', 'db_save', 'other') then
    raise exception 'INVALID_LOG' using detail = 'stage must be ocr, vocab_llm, text_llm, meaning_check, db_save or other.';
  end if;
  if coalesce(btrim(p_error_code), '') = '' or length(btrim(p_error_code)) > 100 then
    raise exception 'INVALID_LOG' using detail = 'error_code is required (max 100 chars).';
  end if;
  if p_page_id is not null
     and not exists (select 1 from public.source_pages sp where sp.id = p_page_id and sp.user_id = v_uid) then
    raise exception 'PAGE_NOT_FOUND' using hint = 'page_id does not exist or belongs to another user.';
  end if;

  -- rate limit: max 30 logs per user per minute, extra calls are dropped silently
  if (select count(*) from public.error_logs e
       where e.user_id = v_uid and e.created_at > now() - interval '1 minute') >= 30 then
    return null;
  end if;

  if jsonb_typeof(v_details) <> 'object' or octet_length(v_details::text) > 20000 then
    v_details := jsonb_build_object('details_dropped', true);
  end if;

  insert into public.error_logs
    (user_id, page_id, stage, error_code, error_message, llm_model, prompt_version, details)
  values
    (v_uid, p_page_id, p_stage, btrim(p_error_code), left(p_error_message, 2000),
     left(nullif(btrim(p_llm_model), ''), 200), left(nullif(btrim(p_prompt_version), ''), 200), v_details)
  returning id into v_id;

  return v_id;
end;
$$;

revoke all on function public.log_error(text, text, text, uuid, text, text, jsonb) from public, anon;
grant execute on function public.log_error(text, text, text, uuid, text, text, jsonb) to authenticated;