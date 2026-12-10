-- =====================================================================
-- MIRI — DB test: failure log (EL01–EL12)
-- Save as: database/tests/error_log_test.sql
--
-- How to run: paste the WHOLE file into the Supabase SQL Editor and Run.
-- Runs inside one transaction and rolls back: no test data is left behind.
-- =====================================================================

begin;

drop table if exists pg_temp._t;
create temp table _t (test text, name text, ok boolean, detail text, at timestamptz default clock_timestamp());
grant insert, select on _t to authenticated, anon;

create or replace function pg_temp.check(p_test text, p_name text, p_ok boolean, p_detail text default null)
returns void language sql as $$
  insert into _t (test, name, ok, detail) values (p_test, p_name, coalesce(p_ok, false), p_detail);
$$;

create or replace function pg_temp.as_user(p_uid uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, false);
$$;

insert into auth.users (id) values
  ('aaaaaaaa-0000-4000-8000-0000000000e1'),
  ('bbbbbbbb-0000-4000-8000-0000000000e2');

-- ---------------------------------------------------------------- user A
select pg_temp.as_user('aaaaaaaa-0000-4000-8000-0000000000e1');

-- EL01 log an LLM failure for own page
do $$
declare p record; v_id bigint; r record;
begin
  select * into p from public.upsert_source_page('en', null, 'I walked to the station in the rain.', null);
  perform set_config('test.pageA', p.page_id::text, false);
  v_id := public.log_error('vocab_llm', 'TIMEOUT', 'LLM did not answer in 30 s', p.page_id,
                           'test-model', 'vocab-v1', '{"http_status":504,"retry":2}'::jsonb);
  select * into r from public.error_logs where id = v_id;
  perform pg_temp.check('EL01', 'log LLM failure -> row saved with page/model/details',
    v_id is not null and r.user_id = 'aaaaaaaa-0000-4000-8000-0000000000e1' and r.page_id = p.page_id
      and r.stage = 'vocab_llm' and r.error_code = 'TIMEOUT' and (r.details->>'retry')::int = 2,
    format('id %s', v_id));
exception when others then
  perform pg_temp.check('EL01', 'log LLM failure', false, sqlerrm);
end $$;

-- EL02 log without a page (e.g. OCR failed before a page exists)
do $$
declare v_id bigint;
begin
  v_id := public.log_error('ocr', 'OCR_EMPTY_TEXT');
  perform pg_temp.check('EL02', 'log without page_id -> saved', v_id is not null, null);
exception when others then
  perform pg_temp.check('EL02', 'log without page_id', false, sqlerrm);
end $$;

-- EL03 invalid stage / empty code rejected
do $$
declare e1 text; e2 text;
begin
  begin perform public.log_error('frontend', 'X'); exception when others then e1 := sqlerrm; end;
  begin perform public.log_error('ocr', '  ');     exception when others then e2 := sqlerrm; end;
  perform pg_temp.check('EL03', 'bad stage / empty code -> INVALID_LOG',
    e1 = 'INVALID_LOG' and e2 = 'INVALID_LOG', format('%s / %s', e1, e2));
end $$;

-- EL04 long message is cut, oversized details dropped (log still saved)
do $$
declare v_id bigint; r record;
begin
  v_id := public.log_error('text_llm', 'INVALID_JSON', repeat('x', 5000), null, null, null,
                           jsonb_build_object('raw', repeat('y', 30000)));
  select * into r from public.error_logs where id = v_id;
  perform pg_temp.check('EL04', 'long message cut to 2,000, big details dropped',
    length(r.error_message) = 2000 and r.details = '{"details_dropped": true}'::jsonb,
    format('msg %s chars, details %s', length(r.error_message), r.details));
exception when others then
  perform pg_temp.check('EL04', 'size limits', false, sqlerrm);
end $$;

-- ---------------------------------------------------------------- user B
select pg_temp.as_user('bbbbbbbb-0000-4000-8000-0000000000e2');

-- EL05 B cannot attach a log to A's page
do $$
begin
  perform public.log_error('db_save', 'X', null, current_setting('test.pageA')::uuid);
  perform pg_temp.check('EL05', 'B logs on A''s page -> PAGE_NOT_FOUND', false, 'saved!');
exception when others then
  perform pg_temp.check('EL05', 'B logs on A''s page -> PAGE_NOT_FOUND', sqlerrm = 'PAGE_NOT_FOUND', sqlerrm);
end $$;

-- EL06 rate limit: 30 per minute, the rest dropped without error
do $$
declare i int; v_id bigint; n_null int := 0;
begin
  for i in 1..35 loop
    v_id := public.log_error('other', 'LOOP_TEST');
    if v_id is null then n_null := n_null + 1; end if;
  end loop;
  perform pg_temp.check('EL06', '35 logs in a minute -> 30 saved, 5 dropped', n_null = 5,
    format('%s dropped', n_null));
exception when others then
  perform pg_temp.check('EL06', 'rate limit', false, sqlerrm);
end $$;

set role authenticated;

-- EL07 users cannot read the log (even their own); EL08 direct insert denied
do $$
begin
  perform count(*) from public.error_logs;
  perform pg_temp.check('EL07', 'user reads error_logs -> denied', false, 'read succeeded!');
exception when insufficient_privilege then
  perform pg_temp.check('EL07', 'user reads error_logs -> denied', true, sqlerrm);
when others then
  perform pg_temp.check('EL07', 'user reads error_logs -> denied', false, sqlerrm);
end $$;

do $$
begin
  insert into public.error_logs (user_id, stage, error_code)
  values ('bbbbbbbb-0000-4000-8000-0000000000e2', 'other', 'FAKE');
  perform pg_temp.check('EL08', 'direct insert -> denied', false, 'insert succeeded!');
exception when insufficient_privilege then
  perform pg_temp.check('EL08', 'direct insert -> denied', true, sqlerrm);
when others then
  perform pg_temp.check('EL08', 'direct insert -> denied', false, sqlerrm);
end $$;
reset role;

-- EL09 anon (not signed in) cannot call; deleting the page keeps the log (page_id -> null)
set role anon;
do $$
begin
  perform public.log_error('ocr', 'X');
  perform pg_temp.check('EL09a', 'anon key cannot call log_error', false, 'call succeeded!');
exception when insufficient_privilege then
  perform pg_temp.check('EL09a', 'anon key cannot call log_error', true, sqlerrm);
when others then
  perform pg_temp.check('EL09a', 'anon key cannot call log_error', false, sqlerrm);
end $$;
reset role;

do $$
declare n int; n_null int;
begin
  delete from public.source_pages where id = current_setting('test.pageA')::uuid;
  select count(*), count(*) filter (where page_id is null) into n, n_null
    from public.error_logs where user_id = 'aaaaaaaa-0000-4000-8000-0000000000e1';
  perform pg_temp.check('EL09b', 'delete page -> logs kept, page_id becomes null', n = 3 and n_null = 3,
    format('%s logs, %s with null page', n, n_null));
exception when others then
  perform pg_temp.check('EL09b', 'delete page keeps logs', false, sqlerrm);
end $$;

-- ---------------------------------------------------------------- sources (backend / frontend / ai)
select pg_temp.as_user('aaaaaaaa-0000-4000-8000-0000000000e1');

-- EL10 frontend and ai can log with their own source and stages
do $$
declare v1 bigint; v2 bigint; r1 record; r2 record;
begin
  v1 := public.log_error('app', 'SCAN_FAILED', 'scan screen error', p_source => 'frontend',
                         p_details => '{"screen":"scan","app_version":"0.1.0"}'::jsonb);
  v2 := public.log_error('vocab_llm', 'INVALID_JSON', null, p_llm_model => 'test-model', p_source => 'ai');
  select * into r1 from public.error_logs where id = v1;
  select * into r2 from public.error_logs where id = v2;
  perform pg_temp.check('EL10', 'frontend (app) and ai sources saved',
    r1.source = 'frontend' and r1.stage = 'app' and r2.source = 'ai',
    format('%s/%s, %s', r1.source, r1.stage, r2.source));
exception when others then
  perform pg_temp.check('EL10', 'frontend / ai sources', false, sqlerrm);
end $$;

-- EL11 existing backend call (no p_source, positional) still works -> source backend
do $$
declare v bigint; r record;
begin
  v := public.log_error('network', 'TIMEOUT', 'old style call', null, null, null, '{}'::jsonb);
  select * into r from public.error_logs where id = v;
  perform pg_temp.check('EL11', 'call without p_source -> source backend', r.source = 'backend', r.source);
exception when others then
  perform pg_temp.check('EL11', 'call without p_source', false, sqlerrm);
end $$;

-- EL12 unknown source rejected
do $$
begin
  perform public.log_error('app', 'X', p_source => 'mobile');
  perform pg_temp.check('EL12', 'unknown source -> INVALID_LOG', false, 'saved!');
exception when others then
  perform pg_temp.check('EL12', 'unknown source -> INVALID_LOG', sqlerrm = 'INVALID_LOG', sqlerrm);
end $$;

select set_config('request.jwt.claims', '', false);

select test, ok, name, detail from _t order by at;

rollback;