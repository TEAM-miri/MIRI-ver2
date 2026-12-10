-- =====================================================================
-- MIRI — DB test: analysis jobs, quizzes, review history (QJ01–QJ22)
-- Save as: database/tests/quiz_jobs_test.sql
--
-- How to run: paste the WHOLE file into the Supabase SQL Editor and Run.
-- Runs inside one transaction and rolls back: no test data is left behind.
-- =====================================================================

begin;

drop table if exists pg_temp._t;
create temp table _t (test text, name text, ok boolean, detail text, at timestamptz default clock_timestamp());
grant insert, select on _t to authenticated, anon, service_role;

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

-- ---------------------------------------------------------------- fixtures (user A)
-- book1: words w1, w2, w3     book2: word w3 (shared)     page without book: word w4
select pg_temp.as_user('aaaaaaaa-0000-4000-8000-0000000000e1');
do $$
declare b1 uuid; b2 uuid; p1 record; p2 record; p3 record; g uuid; l uuid; w bigint[];
begin
  b1 := public.create_book('Quiz Test Book', 'en');
  b2 := public.create_book('Other Book', 'en');
  select * into p1 from public.register_book_page(b1, 1, 'en', null, 'Zqx test page one for quiz words.');
  select * into p2 from public.register_book_page(b2, 1, 'en', null, 'Zqx test page two for the shared word.');
  select * into p3 from public.upsert_source_page('en', null, 'Zqx test page without a book.', null);

  insert into public.words (language, lemma) values ('en', 'zqxalpha'), ('en', 'zqxbravo'), ('en', 'zqxcharlie'), ('en', 'zqxdelta')
  on conflict do nothing;
  select array_agg(id order by lemma) into w from public.words where lemma in ('zqxalpha', 'zqxbravo', 'zqxcharlie', 'zqxdelta');
  perform set_config('test.w1', w[1]::text, false);
  perform set_config('test.w2', w[2]::text, false);
  perform set_config('test.w3', w[3]::text, false);
  perform set_config('test.w4', w[4]::text, false);
  perform set_config('test.book1', b1::text, false);
  perform set_config('test.book2', b2::text, false);
  perform set_config('test.page1', p1.page_id::text, false);
  perform set_config('test.page2', p2.page_id::text, false);

  -- book1 list: w1 w2 w3
  insert into public.llm_generations (user_id, content_hash, language, meaning_language, level, requested_count, llm_model, prompt_version, entries)
  values ('aaaaaaaa-0000-4000-8000-0000000000e1', p1.content_hash, 'en', 'ko', 'beginner', 3, 'test-model', 'qj-1', '[]') returning id into g;
  insert into public.vocab_lists (user_id, page_id, generation_id, title, saved_at)
  values ('aaaaaaaa-0000-4000-8000-0000000000e1', p1.page_id, g, 'Book1 list', now()) returning id into l;
  insert into public.vocab_entries (list_id, word_id, surface_form, context_meaning, example_sentence, position, in_source)
  values (l, w[1], 'zqxalpha', '알파', 'zqxalpha example.', 1, false),
         (l, w[2], 'zqxbravo', '브라보', 'zqxbravo example.', 2, false),
         (l, w[3], 'zqxcharlie', '찰리', 'zqxcharlie example.', 3, false);
  -- book2 list: w3
  insert into public.llm_generations (user_id, content_hash, language, meaning_language, level, requested_count, llm_model, prompt_version, entries)
  values ('aaaaaaaa-0000-4000-8000-0000000000e1', p2.content_hash, 'en', 'ko', 'beginner', 1, 'test-model', 'qj-1', '[]') returning id into g;
  insert into public.vocab_lists (user_id, page_id, generation_id, title, saved_at)
  values ('aaaaaaaa-0000-4000-8000-0000000000e1', p2.page_id, g, 'Book2 list', now()) returning id into l;
  insert into public.vocab_entries (list_id, word_id, surface_form, context_meaning, example_sentence, position, in_source)
  values (l, w[3], 'zqxcharlie', '찰리', 'zqxcharlie example.', 1, false);
  -- no-book list: w4
  insert into public.llm_generations (user_id, content_hash, language, meaning_language, level, requested_count, llm_model, prompt_version, entries)
  values ('aaaaaaaa-0000-4000-8000-0000000000e1', p3.content_hash, 'en', 'ko', 'beginner', 1, 'test-model', 'qj-1', '[]') returning id into g;
  insert into public.vocab_lists (user_id, page_id, generation_id, title, saved_at)
  values ('aaaaaaaa-0000-4000-8000-0000000000e1', p3.page_id, g, 'No-book list', now()) returning id into l;
  insert into public.vocab_entries (list_id, word_id, surface_form, context_meaning, example_sentence, position, in_source)
  values (l, w[4], 'zqxdelta', '델타', 'zqxdelta example.', 1, false);
end $$;

-- ================================================================ analysis jobs

-- QJ01 create job -> pending, new
do $$
declare r record;
begin
  select * into r from public.create_analysis_job('11111111-0000-4000-8000-0000000000e1',
    current_setting('test.book1')::uuid, '{"level":"beginner","word_count":10}');
  perform set_config('test.job', r.job_id::text, false);
  perform pg_temp.check('QJ01', 'create job -> pending, is_new', r.is_new and r.status = 'pending', format('%s / %s', r.status, r.is_new));
exception when others then
  perform pg_temp.check('QJ01', 'create job', false, sqlerrm);
end $$;

-- QJ02 resend: same request_id + same request (keys in another order) -> same job
do $$
declare r record;
begin
  select * into r from public.create_analysis_job('11111111-0000-4000-8000-0000000000e1',
    current_setting('test.book1')::uuid, '{"word_count":10,"level":"beginner"}');
  perform pg_temp.check('QJ02', 'resend same request -> same job_id, not new',
    not r.is_new and r.job_id = current_setting('test.job')::uuid, format('new %s', r.is_new));
exception when others then
  perform pg_temp.check('QJ02', 'resend job', false, sqlerrm);
end $$;

-- QJ03 same request_id, different request or book -> JOB_CONFLICT
do $$
declare e1 text; e2 text;
begin
  begin perform public.create_analysis_job('11111111-0000-4000-8000-0000000000e1',
          current_setting('test.book1')::uuid, '{"level":"advanced","word_count":10}');
  exception when others then e1 := sqlerrm; end;
  begin perform public.create_analysis_job('11111111-0000-4000-8000-0000000000e1',
          current_setting('test.book2')::uuid, '{"level":"beginner","word_count":10}');
  exception when others then e2 := sqlerrm; end;
  perform pg_temp.check('QJ03', 'same request_id, different request / book -> JOB_CONFLICT',
    e1 = 'JOB_CONFLICT' and e2 = 'JOB_CONFLICT', format('%s / %s', e1, e2));
end $$;

-- QJ04 running (ocr + page) -> running (vocabulary, result) -> done; get_analysis_job shows it all
do $$
declare r record;
begin
  perform public.update_analysis_job(current_setting('test.job')::uuid, 'running', 'ocr', current_setting('test.page1')::uuid);
  perform public.update_analysis_job(current_setting('test.job')::uuid, 'running', 'vocabulary', null, '{"list_id":"x1"}');
  perform public.update_analysis_job(current_setting('test.job')::uuid, 'done', 'indexing', null, '{"paragraphs":3}');
  select * into r from public.get_analysis_job(current_setting('test.job')::uuid);
  perform pg_temp.check('QJ04', 'job steps -> done, stage indexing, page linked, results merged',
    r.status = 'done' and r.stage = 'indexing' and r.page_id = current_setting('test.page1')::uuid
    and r.result = '{"list_id":"x1","paragraphs":3}'::jsonb and r.error_code is null,
    format('%s / %s / %s', r.status, r.stage, r.result));
exception when others then
  perform pg_temp.check('QJ04', 'job steps', false, sqlerrm);
end $$;

-- QJ05 bad updates rejected
do $$
declare j uuid; e1 text; e2 text; e3 text; e4 text;
begin
  begin perform public.update_analysis_job(current_setting('test.job')::uuid, 'running');
  exception when others then e1 := sqlerrm; end;                                      -- done is final
  select job_id into j from public.create_analysis_job('11111111-0000-4000-8000-0000000000e2', current_setting('test.book1')::uuid);
  perform set_config('test.job2', j::text, false);
  begin perform public.update_analysis_job(j, 'failed');
  exception when others then e2 := sqlerrm; end;                                      -- no error_code
  begin perform public.update_analysis_job(j, 'running', 'ocr', current_setting('test.page2')::uuid);
  exception when others then e3 := sqlerrm; end;                                      -- page of another book
  begin perform public.update_analysis_job(j, 'done');
  exception when others then e4 := sqlerrm; end;                                      -- pending -> done
  perform pg_temp.check('QJ05', 'done->running / failed w/o code / other book page / pending->done -> rejected',
    e1 = 'INVALID_JOB_STATE' and e2 = 'INVALID_JOB' and e3 = 'PAGE_NOT_FOUND' and e4 = 'INVALID_JOB_STATE',
    format('%s / %s / %s / %s', e1, e2, e3, e4));
end $$;

-- QJ06 failed job keeps error code + message for the user
do $$
declare r record;
begin
  perform public.update_analysis_job(current_setting('test.job2')::uuid, 'running', 'ocr');
  perform public.update_analysis_job(current_setting('test.job2')::uuid, 'failed', null, null, null,
    'OCR_FAILED', '사진이 흐려서 글자를 읽지 못했어요. 다시 촬영해 주세요.');
  select * into r from public.get_analysis_job(current_setting('test.job2')::uuid);
  perform pg_temp.check('QJ06', 'failed job -> error_code + message, stage kept',
    r.status = 'failed' and r.stage = 'ocr' and r.error_code = 'OCR_FAILED' and r.error_message like '사진이%',
    format('%s / %s / %s', r.status, r.stage, r.error_code));
exception when others then
  perform pg_temp.check('QJ06', 'failed job', false, sqlerrm);
end $$;

-- ================================================================ quizzes

-- QJ07 a user JWT cannot create a quiz
set role authenticated;
do $$
begin
  perform public.create_quiz('aaaaaaaa-0000-4000-8000-0000000000e1', current_setting('test.book1')::uuid,
    '[{"word_id":1,"prompt":"x","choices":[{"id":"a","text":"x"},{"id":"b","text":"y"}],"correct_choice_id":"a"}]');
  perform pg_temp.check('QJ07', 'user JWT calls create_quiz -> denied', false, 'call succeeded!');
exception when insufficient_privilege then
  perform pg_temp.check('QJ07', 'user JWT calls create_quiz -> denied', true, sqlerrm);
when others then
  perform pg_temp.check('QJ07', 'user JWT calls create_quiz -> denied', false, sqlerrm);
end $$;
reset role;

-- QJ08 backend (service_role) creates two quizzes; bad quizzes rejected
set role service_role;
do $$
declare a1 record; a2 record; e1 text; e2 text; e3 text; q text;
begin
  q := format('[
    {"word_id":%s,"prompt":"zqxalpha 뜻은?","choices":[{"id":"a","text":"알파"},{"id":"b","text":"브라보"},{"id":"c","text":"찰리"}],"correct_choice_id":"a"},
    {"word_id":%s,"prompt":"zqxbravo 뜻은?","choices":[{"id":"a","text":"알파"},{"id":"b","text":"브라보"}],"correct_choice_id":"b"},
    {"word_id":%s,"prompt":"zqxcharlie 뜻은?","choices":[{"id":"a","text":"찰리"},{"id":"b","text":"델타"}],"correct_choice_id":"a"}]',
    current_setting('test.w1'), current_setting('test.w2'), current_setting('test.w3'));
  select * into a1 from public.create_quiz('aaaaaaaa-0000-4000-8000-0000000000e1', current_setting('test.book1')::uuid, q::jsonb);
  select * into a2 from public.create_quiz('aaaaaaaa-0000-4000-8000-0000000000e1', current_setting('test.book1')::uuid, q::jsonb);
  perform set_config('test.att1', a1.attempt_id::text, false);
  perform set_config('test.att2', a2.attempt_id::text, false);

  begin perform public.create_quiz('aaaaaaaa-0000-4000-8000-0000000000e1', current_setting('test.book1')::uuid,
          format('[{"word_id":%s,"prompt":"x","choices":[{"id":"a","text":"x"},{"id":"b","text":"y"}],"correct_choice_id":"a"}]',
                 current_setting('test.w4'))::jsonb);
  exception when others then e1 := sqlerrm; end;                                      -- w4 not in book1
  begin perform public.create_quiz('aaaaaaaa-0000-4000-8000-0000000000e1', current_setting('test.book1')::uuid,
          format('[{"word_id":%s,"prompt":"x","choices":[{"id":"a","text":"x"},{"id":"b","text":"y"}],"correct_choice_id":"z"}]',
                 current_setting('test.w1'))::jsonb);
  exception when others then e2 := sqlerrm; end;                                      -- answer not a choice
  begin perform public.create_quiz('bbbbbbbb-0000-4000-8000-0000000000e2', current_setting('test.book1')::uuid, q::jsonb);
  exception when others then e3 := sqlerrm; end;                                      -- wrong user for book
  perform pg_temp.check('QJ08', 'service_role creates quiz (3 q); word not in book / bad answer / other user -> rejected',
    a1.question_count = 3 and e1 = 'INVALID_QUIZ' and e2 = 'INVALID_QUIZ' and e3 = 'BOOK_NOT_FOUND',
    format('q %s / %s / %s / %s', a1.question_count, e1, e2, e3));
exception when others then
  perform pg_temp.check('QJ08', 'create quiz', false, sqlerrm);
end $$;
reset role;

-- QJ09 before submit: app sees questions but never the answer
select pg_temp.as_user('aaaaaaaa-0000-4000-8000-0000000000e1');
set role authenticated;
do $$
declare n int; n_ans int; e1 text; e2 text;
begin
  select count(*), count(correct_choice_id) into n, n_ans from public.get_quiz(current_setting('test.att1')::uuid);
  begin perform correct_choice_id from public.quiz_questions;
  exception when insufficient_privilege then e1 := 'denied'; when others then e1 := sqlerrm; end;
  begin perform * from public.quiz_questions;
  exception when insufficient_privilege then e2 := 'denied'; when others then e2 := sqlerrm; end;
  perform pg_temp.check('QJ09', 'get_quiz -> 3 questions, 0 answers; reading correct_choice_id denied',
    n = 3 and n_ans = 0 and e1 = 'denied' and e2 = 'denied', format('%s q, %s answers, %s / %s', n, n_ans, e1, e2));
exception when others then
  perform pg_temp.check('QJ09', 'answer hidden', false, sqlerrm);
end $$;

-- store question ids by word for the next tests
do $$
begin
  perform set_config('test.a1q1', (select question_id::text from public.get_quiz(current_setting('test.att1')::uuid) where question_no = 1), false);
  perform set_config('test.a1q2', (select question_id::text from public.get_quiz(current_setting('test.att1')::uuid) where question_no = 2), false);
  perform set_config('test.a1q3', (select question_id::text from public.get_quiz(current_setting('test.att1')::uuid) where question_no = 3), false);
  perform set_config('test.a2q1', (select question_id::text from public.get_quiz(current_setting('test.att2')::uuid) where question_no = 1), false);
  perform set_config('test.a2q2', (select question_id::text from public.get_quiz(current_setting('test.att2')::uuid) where question_no = 2), false);
  perform set_config('test.a2q3', (select question_id::text from public.get_quiz(current_setting('test.att2')::uuid) where question_no = 3), false);
end $$;
reset role;

-- QJ10 submit: q1 right, q2 wrong, q3 skipped -> 1/3; review history created
do $$
declare n int; c int; w1 record; w2 record; w3 record;
begin
  select count(*), max(correct_count) into n, c from public.submit_quiz(current_setting('test.att1')::uuid,
    '22222222-0000-4000-8000-0000000000e1',
    format('[{"question_id":"%s","selected_choice_id":"a"},{"question_id":"%s","selected_choice_id":"a"},{"question_id":"%s","selected_choice_id":null}]',
      current_setting('test.a1q1'), current_setting('test.a1q2'), current_setting('test.a1q3'))::jsonb);
  select * into w1 from public.user_words where user_id = 'aaaaaaaa-0000-4000-8000-0000000000e1' and word_id = current_setting('test.w1')::bigint;
  select * into w2 from public.user_words where user_id = 'aaaaaaaa-0000-4000-8000-0000000000e1' and word_id = current_setting('test.w2')::bigint;
  select * into w3 from public.user_words where user_id = 'aaaaaaaa-0000-4000-8000-0000000000e1' and word_id = current_setting('test.w3')::bigint;
  perform pg_temp.check('QJ10', 'submit -> 1/3 correct; w1 stage1 +1d, w2/w3 wrong stage0',
    n = 3 and c = 1
    and w1.correct_count = 1 and w1.review_stage = 1 and w1.next_review_at between now() + interval '23 hours' and now() + interval '25 hours'
    and w2.wrong_count = 1 and w2.review_stage = 0 and w3.wrong_count = 1,
    format('rows %s, correct %s; w1 c%s s%s; w2 w%s; w3 w%s', n, c, w1.correct_count, w1.review_stage, w2.wrong_count, w3.wrong_count));
exception when others then
  perform pg_temp.check('QJ10', 'submit', false, sqlerrm);
end $$;

-- QJ11 resend (same submission_id, same answers, different order) -> stored result, nothing counted twice
do $$
declare n int; c int; v_new boolean; w1 record;
begin
  select count(*), max(correct_count), bool_or(is_new) into n, c, v_new from public.submit_quiz(current_setting('test.att1')::uuid,
    '22222222-0000-4000-8000-0000000000e1',
    format('[{"question_id":"%s","selected_choice_id":null},{"question_id":"%s","selected_choice_id":"a"},{"question_id":"%s","selected_choice_id":"a"}]',
      current_setting('test.a1q3'), current_setting('test.a1q1'), current_setting('test.a1q2'))::jsonb);
  select * into w1 from public.user_words where user_id = 'aaaaaaaa-0000-4000-8000-0000000000e1' and word_id = current_setting('test.w1')::bigint;
  perform pg_temp.check('QJ11', 'resend -> stored result (is_new false), counts unchanged',
    n = 3 and c = 1 and not v_new and w1.correct_count = 1,
    format('rows %s, correct %s, new %s, w1 correct %s', n, c, v_new, w1.correct_count));
exception when others then
  perform pg_temp.check('QJ11', 'resend', false, sqlerrm);
end $$;

-- QJ12 same submission_id, different answers -> SUBMISSION_CONFLICT
-- QJ13 another submission_id on a submitted attempt -> ALREADY_ANSWERED
do $$
declare e1 text; e2 text; a text;
begin
  a := format('[{"question_id":"%s","selected_choice_id":"a"},{"question_id":"%s","selected_choice_id":"b"},{"question_id":"%s","selected_choice_id":"a"}]',
      current_setting('test.a1q1'), current_setting('test.a1q2'), current_setting('test.a1q3'));
  begin perform public.submit_quiz(current_setting('test.att1')::uuid, '22222222-0000-4000-8000-0000000000e1', a::jsonb);
  exception when others then e1 := sqlerrm; end;
  begin perform public.submit_quiz(current_setting('test.att1')::uuid, '22222222-0000-4000-8000-0000000000e9', a::jsonb);
  exception when others then e2 := sqlerrm; end;
  perform pg_temp.check('QJ12', 'same submission_id, different answers -> SUBMISSION_CONFLICT', e1 = 'SUBMISSION_CONFLICT', e1);
  perform pg_temp.check('QJ13', 'new submission_id on submitted attempt -> ALREADY_ANSWERED', e2 = 'ALREADY_ANSWERED', e2);
end $$;

-- QJ14 bad answer sets rejected (attempt 2, still open)
do $$
declare e1 text; e2 text; e3 text; e4 text;
begin
  begin perform public.submit_quiz(current_setting('test.att2')::uuid, '22222222-0000-4000-8000-0000000000e2',
          format('[{"question_id":"%s","selected_choice_id":"a"},{"question_id":"%s","selected_choice_id":"a"},{"question_id":"%s","selected_choice_id":"a"}]',
            current_setting('test.a2q1'), current_setting('test.a2q1'), current_setting('test.a2q3'))::jsonb);
  exception when others then e1 := sqlerrm; end;                                      -- duplicate question
  begin perform public.submit_quiz(current_setting('test.att2')::uuid, '22222222-0000-4000-8000-0000000000e2',
          format('[{"question_id":"%s","selected_choice_id":"a"}]', current_setting('test.a2q1'))::jsonb);
  exception when others then e2 := sqlerrm; end;                                      -- missing questions
  begin perform public.submit_quiz(current_setting('test.att2')::uuid, '22222222-0000-4000-8000-0000000000e2',
          format('[{"question_id":"%s","selected_choice_id":"z"},{"question_id":"%s","selected_choice_id":"a"},{"question_id":"%s","selected_choice_id":"a"}]',
            current_setting('test.a2q1'), current_setting('test.a2q2'), current_setting('test.a2q3'))::jsonb);
  exception when others then e3 := sqlerrm; end;                                      -- choice not offered
  begin perform public.submit_quiz(current_setting('test.att2')::uuid, '22222222-0000-4000-8000-0000000000e2',
          format('[{"question_id":"%s","selected_choice_id":"a"},{"question_id":"%s","selected_choice_id":"a"},{"question_id":"%s","selected_choice_id":"a"}]',
            current_setting('test.a1q1'), current_setting('test.a2q2'), current_setting('test.a2q3'))::jsonb);
  exception when others then e4 := sqlerrm; end;                                      -- question of another attempt
  perform pg_temp.check('QJ14', 'duplicate / missing / unknown choice / other attempt''s question -> INVALID_ANSWERS',
    e1 = 'INVALID_ANSWERS' and e2 = 'INVALID_ANSWERS' and e3 = 'INVALID_ANSWERS' and e4 = 'INVALID_ANSWERS',
    format('%s / %s / %s / %s', e1, e2, e3, e4));
end $$;

-- QJ15 submission_id of attempt 1 used for attempt 2 -> SUBMISSION_CONFLICT
do $$
declare e text;
begin
  begin perform public.submit_quiz(current_setting('test.att2')::uuid, '22222222-0000-4000-8000-0000000000e1',
          format('[{"question_id":"%s","selected_choice_id":"a"},{"question_id":"%s","selected_choice_id":"b"},{"question_id":"%s","selected_choice_id":"a"}]',
            current_setting('test.a2q1'), current_setting('test.a2q2'), current_setting('test.a2q3'))::jsonb);
  exception when others then e := sqlerrm; end;
  perform pg_temp.check('QJ15', 'attempt 1''s submission_id on attempt 2 -> SUBMISSION_CONFLICT', e = 'SUBMISSION_CONFLICT', e);
end $$;

-- QJ16 re-study (attempt 2) all correct -> w1 stage 2 (+3 days), w2 back to stage 1
do $$
declare c int; w1 record; w2 record;
begin
  select max(correct_count) into c from public.submit_quiz(current_setting('test.att2')::uuid, '22222222-0000-4000-8000-0000000000e2',
    format('[{"question_id":"%s","selected_choice_id":"a"},{"question_id":"%s","selected_choice_id":"b"},{"question_id":"%s","selected_choice_id":"a"}]',
      current_setting('test.a2q1'), current_setting('test.a2q2'), current_setting('test.a2q3'))::jsonb);
  select * into w1 from public.user_words where user_id = 'aaaaaaaa-0000-4000-8000-0000000000e1' and word_id = current_setting('test.w1')::bigint;
  select * into w2 from public.user_words where user_id = 'aaaaaaaa-0000-4000-8000-0000000000e1' and word_id = current_setting('test.w2')::bigint;
  perform pg_temp.check('QJ16', 'attempt 2: 3/3; w1 2 correct stage2 (+3d); w2 1 right 1 wrong stage1',
    c = 3 and w1.correct_count = 2 and w1.review_stage = 2
    and w1.next_review_at between now() + interval '71 hours' and now() + interval '73 hours'
    and w2.correct_count = 1 and w2.wrong_count = 1 and w2.review_stage = 1,
    format('correct %s; w1 c%s s%s; w2 c%s w%s s%s', c, w1.correct_count, w1.review_stage, w2.correct_count, w2.wrong_count, w2.review_stage));
exception when others then
  perform pg_temp.check('QJ16', 're-study', false, sqlerrm);
end $$;

-- QJ17 after submit, get_quiz shows the answers
do $$
declare n int; n_ok int;
begin
  select count(correct_choice_id), count(*) filter (where is_correct) into n, n_ok
    from public.get_quiz(current_setting('test.att1')::uuid);
  perform pg_temp.check('QJ17', 'get_quiz after submit -> answers shown, 1 correct', n = 3 and n_ok = 1, format('%s answers, %s correct', n, n_ok));
exception when others then
  perform pg_temp.check('QJ17', 'get_quiz after submit', false, sqlerrm);
end $$;

-- QJ18 review list: only words that are due; book filter works
do $$
declare n_all int; n_b2 int;
begin
  update public.user_words set next_review_at = now() - interval '1 minute'
   where user_id = 'aaaaaaaa-0000-4000-8000-0000000000e1' and word_id in (current_setting('test.w2')::bigint, current_setting('test.w3')::bigint);
  select count(*) into n_all from public.get_review_words();
  select count(*) into n_b2 from public.get_review_words(current_setting('test.book2')::uuid);
  perform pg_temp.check('QJ18', 'due words: 2 overall (w2, w3), book2 filter -> 1 (w3)',
    n_all = 2 and n_b2 = 1, format('all %s, book2 %s', n_all, n_b2));
exception when others then
  perform pg_temp.check('QJ18', 'review words', false, sqlerrm);
end $$;

-- ---------------------------------------------------------------- user B
select pg_temp.as_user('bbbbbbbb-0000-4000-8000-0000000000e2');

-- QJ19 B cannot touch A's jobs / quizzes; sees 0 rows
do $$
declare e1 text; e2 text; e3 text; e4 text;
begin
  begin perform public.get_analysis_job(current_setting('test.job')::uuid); exception when others then e1 := sqlerrm; end;
  begin perform public.update_analysis_job(current_setting('test.job2')::uuid, 'running'); exception when others then e2 := sqlerrm; end;
  begin perform public.get_quiz(current_setting('test.att1')::uuid); exception when others then e3 := sqlerrm; end;
  begin perform public.submit_quiz(current_setting('test.att1')::uuid, '22222222-0000-4000-8000-0000000000e1',
          format('[{"question_id":"%s","selected_choice_id":"a"}]', current_setting('test.a1q1'))::jsonb);
  exception when others then e4 := sqlerrm; end;
  perform pg_temp.check('QJ19', 'B: get/update A''s job, get/submit A''s quiz -> not found',
    e1 = 'JOB_NOT_FOUND' and e2 = 'JOB_NOT_FOUND' and e3 = 'QUIZ_NOT_FOUND' and e4 = 'QUIZ_NOT_FOUND',
    format('%s / %s / %s / %s', e1, e2, e3, e4));
end $$;

set role authenticated;
do $$
declare n1 int; n2 int; n3 int; n4 int; e text;
begin
  select count(*) into n1 from public.analysis_jobs;
  select count(*) into n2 from public.quiz_attempts;
  select count(*) into n3 from public.quiz_answers;
  select count(*) into n4 from public.user_words;
  begin insert into public.quiz_answers (user_id, attempt_id, question_id, selected_choice_id, is_correct)
        values ('bbbbbbbb-0000-4000-8000-0000000000e2', current_setting('test.att1')::uuid, current_setting('test.a1q1')::uuid, 'a', true);
  exception when insufficient_privilege then e := 'denied'; when others then e := sqlerrm; end;
  perform pg_temp.check('QJ20', 'B reads 0 jobs / attempts / answers / user_words; direct insert denied',
    n1 = 0 and n2 = 0 and n3 = 0 and n4 = 0 and e = 'denied', format('%s/%s/%s/%s, %s', n1, n2, n3, n4, e));
exception when others then
  perform pg_temp.check('QJ20', 'B direct access', false, sqlerrm);
end $$;
reset role;

-- ---------------------------------------------------------------- user A again
select pg_temp.as_user('aaaaaaaa-0000-4000-8000-0000000000e1');
set role authenticated;

-- QJ21 delete book1 -> quizzes + jobs gone; w1, w2 history deleted (only in book1);
--      w3 kept (also in book2); book2 untouched
do $$
declare n_att int; n_q int; n_job int; h1 int; h2 int; h3 int; c3 int;
begin
  delete from public.books where id = current_setting('test.book1')::uuid;
  select count(*) into n_att from public.quiz_attempts where id in (current_setting('test.att1')::uuid, current_setting('test.att2')::uuid);
  select count(*) into n_q from public.quiz_answers where attempt_id in (current_setting('test.att1')::uuid, current_setting('test.att2')::uuid);
  select count(*) into n_job from public.analysis_jobs where id in (current_setting('test.job')::uuid, current_setting('test.job2')::uuid);
  select count(*) into h1 from public.user_words where word_id = current_setting('test.w1')::bigint;
  select count(*) into h2 from public.user_words where word_id = current_setting('test.w2')::bigint;
  select count(*), max(wrong_count + correct_count) into h3, c3 from public.user_words where word_id = current_setting('test.w3')::bigint;
  perform pg_temp.check('QJ21', 'delete book -> quizzes/jobs gone; w1/w2 history deleted; shared w3 kept with counts',
    n_att = 0 and n_q = 0 and n_job = 0 and h1 = 0 and h2 = 0 and h3 = 1 and c3 = 2,
    format('attempts %s, answers %s, jobs %s; w1 %s, w2 %s, w3 %s (answers %s)', n_att, n_q, n_job, h1, h2, h3, c3));
exception when others then
  perform pg_temp.check('QJ21', 'delete book', false, sqlerrm);
end $$;
reset role;

-- QJ22 anon (not signed in) cannot call
set role anon;
do $$
declare e1 text; e2 text;
begin
  begin perform public.create_analysis_job(gen_random_uuid()); exception when insufficient_privilege then e1 := 'denied'; when others then e1 := sqlerrm; end;
  begin perform public.submit_quiz(gen_random_uuid(), gen_random_uuid(), '[]'); exception when insufficient_privilege then e2 := 'denied'; when others then e2 := sqlerrm; end;
  perform pg_temp.check('QJ22', 'anon key cannot create jobs or submit quizzes', e1 = 'denied' and e2 = 'denied', format('%s / %s', e1, e2));
end $$;
reset role;

select set_config('request.jwt.claims', '', false);

select test, ok, name, detail from _t order by at;

rollback;