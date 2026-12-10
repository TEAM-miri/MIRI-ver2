-- =====================================================================
-- MIRI — DB test: pos / source position, learning language, Q&A logs, streak (WQ01–WQ16)
-- Save as: database/tests/words_qa_test.sql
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
  ('aaaaaaaa-0000-4000-8000-0000000000f1'),
  ('bbbbbbbb-0000-4000-8000-0000000000f2');

select pg_temp.as_user('aaaaaaaa-0000-4000-8000-0000000000f1');

-- fixtures: book1 page 1 + page 2, book2 page 1, paragraphs on all three
do $$
declare b1 uuid; b2 uuid; p1 record; p2 record; p3 record;
begin
  b1 := public.create_book('WQ Book', 'en');
  b2 := public.create_book('WQ Other Book', 'en');
  select * into p1 from public.register_book_page(b1, 1, 'en', null, 'The quick zqxfox jumps over the lazy dog.');
  select * into p2 from public.register_book_page(b1, 2, 'en', null, 'A zqxriver runs through the quiet valley.');
  select * into p3 from public.register_book_page(b2, 1, 'en', null, 'Another book page about zqxstars.');
  perform set_config('test.page3', (select page_id::text from public.register_book_page(b1, 3, 'en', null, 'zqxowl sees zqxowl.')), false);
  perform public.save_page_chunks(p1.page_id, 'test-embed', '[{"chunk_index":0,"content":"The quick zqxfox jumps over the lazy dog.","embedding":[1,0,0]}]');
  perform public.save_page_chunks(p2.page_id, 'test-embed', '[{"chunk_index":0,"content":"A zqxriver runs through the quiet valley.","embedding":[0,1,0]}]');
  perform public.save_page_chunks(p3.page_id, 'test-embed', '[{"chunk_index":0,"content":"Another book page about zqxstars.","embedding":[0,0,1]}]');
  perform set_config('test.book1', b1::text, false);
  perform set_config('test.book2', b2::text, false);
  perform set_config('test.page1', p1.page_id::text, false);
  perform set_config('test.page2', p2.page_id::text, false);
  perform set_config('test.par1', (select id::text from public.page_chunks where page_id = p1.page_id), false);
  perform set_config('test.par2', (select id::text from public.page_chunks where page_id = p2.page_id), false);
  perform set_config('test.par3', (select id::text from public.page_chunks where page_id = p3.page_id), false);
end $$;

-- WQ01 word list: pos stored (lowercased), source_offset = where the word is in the page, display order kept
do $$
declare r record; e1 record; e2 record; e3 record;
begin
  select * into r from public.create_vocab_list(current_setting('test.page1')::uuid, 'test-model', 'wq-1', '[
    {"lemma":"zqxfox","surface_form":"zqxfox","context_meaning":"여우","example_sentence":"The zqxfox ran.","pos":" Noun "},
    {"lemma":"jump","surface_form":"Jumps","context_meaning":"뛰다","example_sentence":"It jumps.","pos":"verb"},
    {"lemma":"zqxmissing","surface_form":"zqxmissing","context_meaning":"없음","example_sentence":"Not here.","pos":null}
  ]'::jsonb, 'ko', 'beginner', 3);
  perform set_config('test.list1', r.list_id::text, false);
  select * into e1 from public.vocab_entries where list_id = r.list_id and position = 1;
  select * into e2 from public.vocab_entries where list_id = r.list_id and position = 2;
  select * into e3 from public.vocab_entries where list_id = r.list_id and position = 3;
  perform pg_temp.check('WQ01', 'pos stored lowercase; source_offset 10 / 17 (case-insensitive) / NULL if not in page',
    r.entry_count = 3 and e1.pos = 'noun' and e1.source_offset = 10 and e2.pos = 'verb' and e2.source_offset = 17
    and e3.pos is null and e3.source_offset is null,
    format('pos %s/%s/%s, offset %s/%s/%s', e1.pos, e2.pos, e3.pos, e1.source_offset, e2.source_offset, e3.source_offset));
exception when others then
  perform pg_temp.check('WQ01', 'word list with pos', false, sqlerrm);
end $$;

-- WQ13 AI-sent source_offset: kept when the text there is the word, otherwise first occurrence
do $$
declare r record; e1 record; e2 record;
begin
  select * into r from public.create_vocab_list(current_setting('test.page3')::uuid, 'test-model', 'wq-1', '[
    {"lemma":"zqxowl","surface_form":"zqxowl","context_meaning":"올빼미","example_sentence":"An zqxowl.","pos":"noun","source_offset":12},
    {"lemma":"see","surface_form":"sees","context_meaning":"보다","example_sentence":"She sees.","pos":"verb","source_offset":0}
  ]'::jsonb, 'ko', 'beginner', 2);
  perform set_config('test.list3', r.list_id::text, false);
  select * into e1 from public.vocab_entries where list_id = r.list_id and position = 1;
  select * into e2 from public.vocab_entries where list_id = r.list_id and position = 2;
  perform pg_temp.check('WQ13', 'AI offset 12 (2nd zqxowl) kept; wrong offset 0 for "sees" -> corrected to 7',
    e1.source_offset = 12 and e2.source_offset = 7, format('%s / %s', e1.source_offset, e2.source_offset));
exception when others then
  perform pg_temp.check('WQ13', 'AI offset', false, sqlerrm);
end $$;

-- WQ14 settings a list was made with
do $$
declare r record;
begin
  select * into r from public.get_vocab_list_settings(current_setting('test.list1')::uuid);
  perform pg_temp.check('WQ14', 'get_vocab_list_settings -> en / ko / beginner / 3 / test-model / wq-1',
    r.language = 'en' and r.meaning_language = 'ko' and r.level = 'beginner' and r.requested_count = 3
    and r.llm_model = 'test-model' and r.prompt_version = 'wq-1' and r.page_id = current_setting('test.page1')::uuid,
    format('%s %s %s %s %s %s', r.language, r.meaning_language, r.level, r.requested_count, r.llm_model, r.prompt_version));
exception when others then
  perform pg_temp.check('WQ14', 'list settings', false, sqlerrm);
end $$;

-- WQ02 bad pos rejected; v1 call without pos still works (same list returned on repeat)
do $$
declare e1 text; e2 text; r record;
begin
  begin perform public.create_vocab_list(current_setting('test.page2')::uuid, 'test-model', 'wq-1',
          '[{"lemma":"a","surface_form":"a","context_meaning":"x","example_sentence":"a.","pos":5}]', 'ko', 'beginner', 1);
  exception when others then e1 := sqlerrm; end;
  begin perform public.create_vocab_list(current_setting('test.page2')::uuid, 'test-model', 'wq-1',
          '[{"lemma":"a","surface_form":"a","context_meaning":"x","example_sentence":"a.","pos":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}]', 'ko', 'beginner', 1);
  exception when others then e2 := sqlerrm; end;
  select * into r from public.create_vocab_list(current_setting('test.page1')::uuid, 'test-model', 'wq-1', null, 'ko', 'beginner', 3);
  perform pg_temp.check('WQ02', 'pos not a string / too long -> INVALID_ENTRY; repeat call -> same list (cache)',
    e1 = 'INVALID_ENTRY' and e2 = 'INVALID_ENTRY' and r.list_id = current_setting('test.list1')::uuid and r.cache_hit,
    format('%s / %s / same list %s', e1, e2, r.list_id = current_setting('test.list1')::uuid));
exception when others then
  perform pg_temp.check('WQ02', 'bad pos', false, sqlerrm);
end $$;

-- WQ03 learning language: user sets own; invalid value rejected
set role authenticated;
do $$
declare v text; e text;
begin
  update public.profiles set learning_language = 'en' where id = 'aaaaaaaa-0000-4000-8000-0000000000f1';
  select learning_language into v from public.profiles where id = 'aaaaaaaa-0000-4000-8000-0000000000f1';
  begin update public.profiles set learning_language = 'fr' where id = 'aaaaaaaa-0000-4000-8000-0000000000f1';
  exception when check_violation then e := 'rejected'; when others then e := sqlerrm; end;
  perform pg_temp.check('WQ03', 'learning_language en saved; fr rejected', v = 'en' and e = 'rejected', format('%s / %s', v, e));
exception when others then
  perform pg_temp.check('WQ03', 'learning language', false, sqlerrm);
end $$;
reset role;

-- WQ04 save Q&A with 2 sources -> history shows page number, version, paragraph text
do $$
declare s record; g record;
begin
  select * into s from public.save_qa_log('44444444-0000-4000-8000-0000000000f1', current_setting('test.book1')::uuid,
    'What does the fox do?', 'The fox jumps over the lazy dog (page 1).', 'qwen3:4b',
    format('[{"paragraph_id":%s,"similarity":0.91},{"paragraph_id":%s,"similarity":0.42}]',
           current_setting('test.par1'), current_setting('test.par2'))::jsonb);
  perform set_config('test.qa1', s.qa_id::text, false);
  select * into g from public.get_qa_logs(current_setting('test.book1')::uuid);
  perform pg_temp.check('WQ04', 'save Q&A (2 sources) -> history with page 1 first, text included',
    s.is_new and s.source_count = 2 and g.qa_id = s.qa_id and jsonb_array_length(g.sources) = 2
    and (g.sources->0->>'page_number')::int = 1 and (g.sources->1->>'page_number')::int = 2
    and (g.sources->0->>'version')::int = 1 and g.sources->0->>'content' like '%zqxfox%'
    and (g.sources->0->>'is_latest')::boolean,
    format('new %s, sources %s, first page %s', s.is_new, s.source_count, g.sources->0->>'page_number'));
exception when others then
  perform pg_temp.check('WQ04', 'save Q&A', false, sqlerrm);
end $$;

-- WQ05 resend same -> same qa_id; same request_id, different answer -> QA_CONFLICT
do $$
declare s record; e text; n int;
begin
  select * into s from public.save_qa_log('44444444-0000-4000-8000-0000000000f1', current_setting('test.book1')::uuid,
    'What does the fox do?', 'The fox jumps over the lazy dog (page 1).', 'qwen3:4b',
    format('[{"paragraph_id":%s,"similarity":0.91},{"paragraph_id":%s,"similarity":0.42}]',
           current_setting('test.par1'), current_setting('test.par2'))::jsonb);
  begin perform public.save_qa_log('44444444-0000-4000-8000-0000000000f1', current_setting('test.book1')::uuid,
          'What does the fox do?', 'A different answer.', 'qwen3:4b', '[]');
  exception when others then e := sqlerrm; end;
  select count(*) into n from public.qa_logs where user_id = 'aaaaaaaa-0000-4000-8000-0000000000f1';
  perform pg_temp.check('WQ05', 'resend -> same qa_id, not new; different content -> QA_CONFLICT; 1 row',
    not s.is_new and s.qa_id = current_setting('test.qa1')::uuid and e = 'QA_CONFLICT' and n = 1,
    format('new %s, %s, rows %s', s.is_new, e, n));
exception when others then
  perform pg_temp.check('WQ05', 'Q&A resend', false, sqlerrm);
end $$;

-- WQ06 bad Q&A rejected; no sources allowed
do $$
declare e1 text; e2 text; e3 text; s record;
begin
  begin perform public.save_qa_log(gen_random_uuid(), current_setting('test.book1')::uuid, 'q?', 'a.', 'qwen3:4b',
          format('[{"paragraph_id":%s,"similarity":0.5}]', current_setting('test.par3'))::jsonb);
  exception when others then e1 := sqlerrm; end;                                      -- paragraph of another book
  begin perform public.save_qa_log(gen_random_uuid(), current_setting('test.book1')::uuid, 'q?', 'a.', 'qwen3:4b',
          format('[{"paragraph_id":%s},{"paragraph_id":%s}]', current_setting('test.par1'), current_setting('test.par1'))::jsonb);
  exception when others then e2 := sqlerrm; end;                                      -- same paragraph twice
  begin perform public.save_qa_log(gen_random_uuid(), current_setting('test.book1')::uuid, '   ', 'a.', 'qwen3:4b');
  exception when others then e3 := sqlerrm; end;                                      -- empty question
  select * into s from public.save_qa_log(gen_random_uuid(), current_setting('test.book1')::uuid,
    'Is there a cat?', 'The book does not mention a cat.', 'qwen3:4b');
  perform pg_temp.check('WQ06', 'other book''s paragraph / duplicate / empty question -> INVALID_QA; 0 sources ok',
    e1 = 'INVALID_QA' and e2 = 'INVALID_QA' and e3 = 'INVALID_QA' and s.is_new and s.source_count = 0,
    format('%s / %s / %s / no-source new %s', e1, e2, e3, s.is_new));
exception when others then
  perform pg_temp.check('WQ06', 'bad Q&A', false, sqlerrm);
end $$;

-- WQ07b page 1 edited (new version) -> old Q&A kept, its source says is_latest = false
do $$
declare g record;
begin
  perform public.register_book_page(current_setting('test.book1')::uuid, 1, 'en', null, 'The quick zqxfox leaps over the lazy dog.');
  select * into g from public.get_qa_logs(current_setting('test.book1')::uuid) where qa_id = current_setting('test.qa1')::uuid;
  perform pg_temp.check('WQ07b', 'new page version -> Q&A kept, source v1 is_latest false',
    (g.sources->0->>'version')::int = 1 and (g.sources->0->>'is_latest')::boolean = false and g.sources->0->>'content' like '%zqxfox%',
    format('version %s, latest %s', g.sources->0->>'version', g.sources->0->>'is_latest'));
exception when others then
  perform pg_temp.check('WQ07b', 'version change keeps history', false, sqlerrm);
end $$;

-- WQ07 deleting a page keeps the Q&A source with its page number (paragraph text becomes NULL)
set role authenticated;
do $$
declare g record; src jsonb;
begin
  delete from public.source_pages where id = current_setting('test.page2')::uuid;
  select * into g from public.get_qa_logs(current_setting('test.book1')::uuid) where qa_id = current_setting('test.qa1')::uuid;
  src := g.sources->1;
  perform pg_temp.check('WQ07', 'page deleted -> source kept (page 2), paragraph_id / content NULL',
    jsonb_array_length(g.sources) = 2 and (src->>'page_number')::int = 2
    and src->'paragraph_id' = 'null'::jsonb and src->'content' = 'null'::jsonb,
    format('sources %s, page %s, paragraph %s', jsonb_array_length(g.sources), src->>'page_number', src->'paragraph_id'));
exception when others then
  perform pg_temp.check('WQ07', 'page delete keeps source', false, sqlerrm);
end $$;
reset role;

-- WQ08 streak: quizzes today, yesterday, 2 days ago, and 5-6 days ago -> current 3, longest 3
do $$
declare r record; v_today date := (now() at time zone 'Asia/Seoul')::date; n int;
begin
  insert into public.quiz_attempts (user_id, book_id, status, question_count, correct_count, submission_id, submitted_at)
  select 'aaaaaaaa-0000-4000-8000-0000000000f1', current_setting('test.book1')::uuid, 'submitted', 1, 1, gen_random_uuid(),
         ((v_today - d) + time '12:00') at time zone 'Asia/Seoul'
    from unnest(array[0, 1, 2, 2, 5, 6]) d;
  select * into r from public.get_study_streak();
  perform pg_temp.check('WQ08', 'streak: current 3, longest 3, studied today',
    r.current_streak = 3 and r.longest_streak = 3 and r.studied_today and r.last_study_date = v_today,
    format('current %s, longest %s, today %s', r.current_streak, r.longest_streak, r.studied_today));
exception when others then
  perform pg_temp.check('WQ08', 'streak', false, sqlerrm);
end $$;

-- ---------------------------------------------------------------- user B
select pg_temp.as_user('bbbbbbbb-0000-4000-8000-0000000000f2');

-- WQ09 B: cannot save to / read A's book Q&A; no streak
do $$
declare e1 text; e2 text; e3 text; r record;
begin
  begin perform public.save_qa_log(gen_random_uuid(), current_setting('test.book1')::uuid, 'q?', 'a.', 'qwen3:4b');
  exception when others then e1 := sqlerrm; end;
  begin perform public.get_qa_logs(current_setting('test.book1')::uuid);
  exception when others then e2 := sqlerrm; end;
  begin perform public.get_vocab_list_settings(current_setting('test.list1')::uuid);
  exception when others then e3 := sqlerrm; end;
  select * into r from public.get_study_streak();
  perform pg_temp.check('WQ09', 'B: A''s Q&A -> BOOK_NOT_FOUND, A''s list settings -> LIST_NOT_FOUND; B streak 0',
    e1 = 'BOOK_NOT_FOUND' and e2 = 'BOOK_NOT_FOUND' and e3 = 'LIST_NOT_FOUND' and r.current_streak = 0 and r.longest_streak = 0
    and not r.studied_today and r.last_study_date is null,
    format('%s / %s / %s / streak %s', e1, e2, e3, r.current_streak));
end $$;

set role authenticated;
do $$
declare n1 int; n2 int; e text;
begin
  select count(*) into n1 from public.qa_logs;
  select count(*) into n2 from public.qa_log_sources;
  begin insert into public.qa_logs (user_id, request_id, book_id, question, answer, llm_model)
        values ('bbbbbbbb-0000-4000-8000-0000000000f2', gen_random_uuid(), current_setting('test.book1')::uuid, 'q', 'a', 'm');
  exception when insufficient_privilege then e := 'denied'; when others then e := sqlerrm; end;
  perform pg_temp.check('WQ10', 'B reads 0 Q&A rows / sources; direct insert denied',
    n1 = 0 and n2 = 0 and e = 'denied', format('%s / %s / %s', n1, n2, e));
exception when others then
  perform pg_temp.check('WQ10', 'B direct access', false, sqlerrm);
end $$;
reset role;

-- ---------------------------------------------------------------- user A again
select pg_temp.as_user('aaaaaaaa-0000-4000-8000-0000000000f1');
set role authenticated;

-- WQ15 stuck job: no update for 20 min -> get_analysis_job shows failed / JOB_TIMEOUT; late update rejected; fresh job untouched
reset role;
do $$
declare j1 uuid; j2 uuid; r1 record; r2 record; e text;
begin
  select job_id into j1 from public.create_analysis_job(gen_random_uuid(), current_setting('test.book2')::uuid);
  select job_id into j2 from public.create_analysis_job(gen_random_uuid(), current_setting('test.book2')::uuid);
  perform public.update_analysis_job(j1, 'running', 'vocabulary');
  update public.analysis_jobs set updated_at = now() - interval '20 minutes' where id = j1;
  select * into r1 from public.get_analysis_job(j1);
  select * into r2 from public.get_analysis_job(j2);
  begin perform public.update_analysis_job(j1, 'running', 'summary');
  exception when others then e := sqlerrm; end;
  perform pg_temp.check('WQ15', 'stuck job -> failed JOB_TIMEOUT (stage kept); late update -> INVALID_JOB_STATE; fresh job pending',
    r1.status = 'failed' and r1.error_code = 'JOB_TIMEOUT' and r1.stage = 'vocabulary' and e = 'INVALID_JOB_STATE' and r2.status = 'pending',
    format('%s %s %s / %s / %s', r1.status, r1.error_code, r1.stage, e, r2.status));
exception when others then
  perform pg_temp.check('WQ15', 'stuck job', false, sqlerrm);
end $$;

-- WQ16 backend sweep (service_role) expires stuck jobs of all users; user JWT cannot call it
do $$
declare j uuid; n int; e text;
begin
  select job_id into j from public.create_analysis_job(gen_random_uuid());
  update public.analysis_jobs set updated_at = now() - interval '30 minutes' where id = j;
  set local role authenticated;
  begin perform public.expire_stale_analysis_jobs(); exception when insufficient_privilege then e := 'denied'; when others then e := sqlerrm; end;
  set local role service_role;
  n := public.expire_stale_analysis_jobs();
  reset role;
  perform pg_temp.check('WQ16', 'sweep by service_role -> 1 job expired; user JWT -> denied',
    n = 1 and e = 'denied' and (select status from public.analysis_jobs where id = j) = 'failed', format('%s expired, %s', n, e));
exception when others then
  reset role;
  perform pg_temp.check('WQ16', 'sweep', false, sqlerrm);
end $$;
set role authenticated;

-- WQ11 delete book1 -> its Q&A + sources gone
do $$
declare n1 int; n2 int;
begin
  delete from public.books where id = current_setting('test.book1')::uuid;
  select count(*) into n1 from public.qa_logs where book_id = current_setting('test.book1')::uuid;
  select count(*) into n2 from public.qa_log_sources where qa_id = current_setting('test.qa1')::uuid;
  perform pg_temp.check('WQ11', 'delete book -> Q&A logs and sources deleted', n1 = 0 and n2 = 0, format('%s / %s', n1, n2));
exception when others then
  perform pg_temp.check('WQ11', 'delete book', false, sqlerrm);
end $$;
reset role;

-- WQ12 anon (not signed in) cannot call
set role anon;
do $$
declare e1 text; e2 text;
begin
  begin perform public.save_qa_log(gen_random_uuid(), gen_random_uuid(), 'q', 'a', 'm'); exception when insufficient_privilege then e1 := 'denied'; when others then e1 := sqlerrm; end;
  begin perform public.get_study_streak(); exception when insufficient_privilege then e2 := 'denied'; when others then e2 := sqlerrm; end;
  perform pg_temp.check('WQ12', 'anon key cannot save Q&A or read streak', e1 = 'denied' and e2 = 'denied', format('%s / %s', e1, e2));
end $$;
reset role;

select set_config('request.jwt.claims', '', false);

select test, ok, name, detail from _t order by at;

rollback;