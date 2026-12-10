-- =====================================================================
-- MIRI — DB test: translation & summary storage (TR01–TR12)
-- Save as: database/tests/text_results_test.sql
--
-- How to run: paste the WHOLE file into the Supabase SQL Editor and Run.
-- Runs inside one transaction and rolls back: no test data is left behind.
-- Test text is self-written (no copyrighted book text).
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
  ('aaaaaaaa-0000-4000-8000-0000000000a1'),
  ('bbbbbbbb-0000-4000-8000-0000000000b2');

-- ---------------------------------------------------------------- user A
select pg_temp.as_user('aaaaaaaa-0000-4000-8000-0000000000a1');

-- TR01 save translation + summary for a page
do $$
declare p record; s record;
begin
  select * into p from public.upsert_source_page('ja', null,
    E'朝、駅まで歩いた。\n\n雨が降っていたので、傘をさした。', null);
  perform set_config('test.pageA', p.page_id::text, false);
  select * into s from public.save_text_result(p.page_id, 'both', 'test-model', 'text-v1', 'needs_review',
    p_translation => E'아침에 역까지 걸었다.\n\n비가 와서 우산을 썼다.',
    p_summary     => '화자는 비 오는 아침에 우산을 쓰고 역까지 걸었다.',
    p_details     => '{"translation_segments":[{"source_id":"p1","text":"아침에 역까지 걸었다."},{"source_id":"p2","text":"비가 와서 우산을 썼다."}],
                      "summary_points":[{"text":"비 오는 아침에 역까지 걸었다.","source_ids":["p1","p2"]}],
                      "warnings":["OCR 확인 필요: 예시 경고"]}'::jsonb);
  perform pg_temp.check('TR01', 'save translation + summary (both) -> new row', s.is_new and s.result_id is not null, null);
exception when others then
  perform pg_temp.check('TR01', 'save translation + summary', false, sqlerrm);
end $$;

-- TR02 same page + language + task + model + prompt -> cached, no LLM
do $$
declare c record;
begin
  select * into c from public.get_cached_text_result(current_setting('test.pageA')::uuid, 'both', 'test-model', 'text-v1');
  perform pg_temp.check('TR02', 'same settings -> cache hit with stored text',
    c.cache_hit and c.summary like '화자는%' and c.status = 'needs_review' and c.target_language = 'ko'
      and jsonb_array_length(c.details->'warnings') = 1,
    format('hit %s, lang %s, status %s', c.cache_hit, c.target_language, c.status));
exception when others then
  perform pg_temp.check('TR02', 'cache hit', false, sqlerrm);
end $$;

-- TR03 different target language / prompt version -> no cache
do $$
declare c1 record; c2 record;
begin
  select * into c1 from public.get_cached_text_result(current_setting('test.pageA')::uuid, 'both', 'test-model', 'text-v1', 'en');
  select * into c2 from public.get_cached_text_result(current_setting('test.pageA')::uuid, 'both', 'test-model', 'text-v2');
  perform pg_temp.check('TR03', 'other language or prompt version -> no cache', not c1.cache_hit and not c2.cache_hit, null);
exception when others then
  perform pg_temp.check('TR03', 'cache miss', false, sqlerrm);
end $$;

-- TR04 saving the same key again -> existing row returned, not overwritten
do $$
declare s record; n int; summ text;
begin
  select * into s from public.save_text_result(current_setting('test.pageA')::uuid, 'both', 'test-model', 'text-v1', 'ok',
    p_translation => '다른 번역', p_summary => '다른 요약');
  select count(*), max(summary) into n, summ from public.page_text_results where page_id = current_setting('test.pageA')::uuid;
  perform pg_temp.check('TR04', 'same key saved again -> 1 row, original kept',
    not s.is_new and n = 1 and summ like '화자는%', format('is_new %s, rows %s', s.is_new, n));
exception when others then
  perform pg_temp.check('TR04', 'duplicate save', false, sqlerrm);
end $$;

-- TR05 content must match the task
do $$
declare e1 text; e2 text; s record;
begin
  begin
    perform public.save_text_result(current_setting('test.pageA')::uuid, 'translate', 'test-model', 'text-v1', 'ok',
      p_translation => '번역', p_summary => '요약도 같이');
  exception when others then e1 := sqlerrm; end;
  begin
    perform public.save_text_result(current_setting('test.pageA')::uuid, 'both', 'test-model', 'text-v9', 'ok',
      p_translation => '번역만');
  exception when others then e2 := sqlerrm; end;
  select * into s from public.save_text_result(current_setting('test.pageA')::uuid, 'summarize', 'test-model', 'text-v1', 'ok',
    p_summary => '요약만 저장');
  perform pg_temp.check('TR05', 'task/content mismatch rejected; summarize-only accepted',
    e1 = 'INVALID_TEXT_RESULT' and e2 = 'INVALID_TEXT_RESULT' and s.is_new, format('%s / %s', e1, e2));
exception when others then
  perform pg_temp.check('TR05', 'task/content check', false, sqlerrm);
end $$;

-- TR06 errors are never stored
do $$
begin
  perform public.save_text_result(current_setting('test.pageA')::uuid, 'summarize', 'test-model', 'text-v3', 'error',
    p_summary => 'x');
  perform pg_temp.check('TR06', 'status error -> rejected', false, 'saved!');
exception when others then
  perform pg_temp.check('TR06', 'status error -> rejected', sqlerrm = 'INVALID_STATUS', sqlerrm);
end $$;

-- ---------------------------------------------------------------- user B
select pg_temp.as_user('bbbbbbbb-0000-4000-8000-0000000000b2');

-- TR07 B cannot use A's page
do $$
declare e1 text; e2 text;
begin
  begin perform public.get_cached_text_result(current_setting('test.pageA')::uuid, 'both', 'test-model', 'text-v1');
  exception when others then e1 := sqlerrm; end;
  begin perform public.save_text_result(current_setting('test.pageA')::uuid, 'summarize', 'test-model', 'text-v1', 'ok', p_summary => 'x');
  exception when others then e2 := sqlerrm; end;
  perform pg_temp.check('TR07', 'B reads/saves on A''s page -> PAGE_NOT_FOUND',
    e1 = 'PAGE_NOT_FOUND' and e2 = 'PAGE_NOT_FOUND', format('%s / %s', e1, e2));
end $$;

set role authenticated;

-- TR08 B cannot see A's results (RLS); TR09 direct insert denied
do $$
declare n int;
begin
  select count(*) into n from public.page_text_results;
  perform pg_temp.check('TR08', 'B reads page_text_results -> 0 rows', n = 0, format('%s rows', n));
exception when others then
  perform pg_temp.check('TR08', 'B reads page_text_results', false, sqlerrm);
end $$;

do $$
begin
  insert into public.page_text_results (user_id, page_id, target_language, task, llm_model, prompt_version, summary, status)
  values ('bbbbbbbb-0000-4000-8000-0000000000b2', current_setting('test.pageA')::uuid, 'ko', 'summarize', 'm', 'v', 'x', 'ok');
  perform pg_temp.check('TR09', 'direct insert -> denied', false, 'insert succeeded!');
exception when insufficient_privilege then
  perform pg_temp.check('TR09', 'direct insert -> denied', true, sqlerrm);
when others then
  perform pg_temp.check('TR09', 'direct insert -> denied', false, sqlerrm);
end $$;
reset role;

-- ---------------------------------------------------------------- user A again
select pg_temp.as_user('aaaaaaaa-0000-4000-8000-0000000000a1');
set role authenticated;

-- TR10 A sees own results (what the app does when reopening a list)
do $$
declare n int;
begin
  select count(*) into n from public.page_text_results where page_id = current_setting('test.pageA')::uuid;
  perform pg_temp.check('TR10', 'A reads own results for the page', n = 2, format('%s rows', n));
exception when others then
  perform pg_temp.check('TR10', 'A reads own results', false, sqlerrm);
end $$;

-- TR11 deleting the page removes its translation/summary
do $$
declare n int;
begin
  delete from public.source_pages where id = current_setting('test.pageA')::uuid;
  select count(*) into n from public.page_text_results where page_id = current_setting('test.pageA')::uuid;
  perform pg_temp.check('TR11', 'delete page -> its results deleted', n = 0, format('%s rows left', n));
exception when others then
  perform pg_temp.check('TR11', 'delete page cascade', false, sqlerrm);
end $$;
reset role;

-- TR12 anon (not signed in) cannot call
set role anon;
do $$
begin
  perform public.get_cached_text_result(gen_random_uuid(), 'both', 'm', 'v');
  perform pg_temp.check('TR12', 'anon key cannot call text RPCs', false, 'call succeeded!');
exception when insufficient_privilege then
  perform pg_temp.check('TR12', 'anon key cannot call text RPCs', true, sqlerrm);
when others then
  perform pg_temp.check('TR12', 'anon key cannot call text RPCs', false, sqlerrm);
end $$;
reset role;

select set_config('request.jwt.claims', '', false);

select test, ok, name, detail from _t order by at;

rollback;