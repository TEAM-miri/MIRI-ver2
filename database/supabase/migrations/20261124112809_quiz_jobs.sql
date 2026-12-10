-- =====================================================================
-- MIRI v2 — analysis jobs, quizzes, word review history
-- Save as: database/supabase/migrations/<timestamp>_quiz_jobs.sql
-- Requirements: DB-05 (quiz / review), DB-06 (analysis jobs), DB-07 (book delete)
--
-- Agreed with backend (2026-11-24):
--  * Multiple choice only. The DB grades against the answer stored at quiz
--    creation. The app never receives the answer before submitting, and a
--    user JWT can neither read nor change it.
--  * Quizzes are created by the backend with the service_role key
--    (create_quiz is NOT callable with a user JWT).
--  * One submission per quiz (all questions at once) with one submission_id.
--    Same user + same submission_id + same attempt + same answers
--    -> stored result returned. Different attempt or answers -> SUBMISSION_CONFLICT.
--    Another submission_id for an already submitted attempt -> ALREADY_ANSWERED.
--    Re-study = a new attempt.
--  * Saving answers and updating right/wrong + review state is ONE function
--    call = one transaction.
--  * Analysis job status: pending / running / done / failed, stage separate.
--    Same user + same request_id + same request -> existing job.
--    Same request_id with a different request -> JOB_CONFLICT.
--  * Deleting a book deletes its quizzes. Words that are ONLY in that book
--    lose their review history; words also in another book (or a page without
--    a book) keep it.
--
-- Additive only: db_contract_version stays 2.
-- =====================================================================


-- ---------------------------------------------------------------------
-- 1. user_words: review history (filled by submit_quiz)
--    Review interval after an answer:
--      wrong   -> stage 0, next review in 1 day
--      correct -> stage + 1 (max 4): 1 / 3 / 7 / 14 days
-- ---------------------------------------------------------------------
alter table public.user_words
  add column correct_count     int not null default 0,
  add column wrong_count       int not null default 0,
  add column review_stage      int not null default 0,
  add column last_reviewed_at  timestamptz,
  add column next_review_at    timestamptz;

alter table public.user_words
  add constraint user_words_correct_count_check check (correct_count >= 0),
  add constraint user_words_wrong_count_check   check (wrong_count >= 0),
  add constraint user_words_review_stage_check  check (review_stage between 0 and 4);

create index user_words_user_next_review_idx on public.user_words (user_id, next_review_at)
  where next_review_at is not null;

create function public.review_interval(p_stage int)
returns interval
language sql
immutable
set search_path = ''
as $$
  select case p_stage when 1 then interval '1 day'  when 2 then interval '3 days'
                      when 3 then interval '7 days' when 4 then interval '14 days'
                      else interval '1 day' end;
$$;


-- ---------------------------------------------------------------------
-- 2. analysis_jobs
-- ---------------------------------------------------------------------
create table public.analysis_jobs (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null references public.profiles (id) on delete cascade,
  request_id     uuid not null,                       -- made by the client, same on resend
  book_id        uuid,
  page_id        uuid,                                -- set when the page is registered
  request        jsonb not null default '{}'::jsonb,  -- request body (settings etc.), for conflict check
  status         text not null default 'pending',
  stage          text,
  result         jsonb not null default '{}'::jsonb,  -- e.g. {"list_id": "...", "text_result_id": "..."}
  error_code     text,
  error_message  text,                                -- message for the user
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  started_at     timestamptz,
  finished_at    timestamptz,

  constraint analysis_jobs_request_key unique (user_id, request_id),
  constraint analysis_jobs_book_owner_fkey
    foreign key (book_id, user_id) references public.books (id, user_id) on delete cascade,
  constraint analysis_jobs_page_owner_fkey
    foreign key (page_id, user_id) references public.source_pages (id, user_id) on delete cascade,
  constraint analysis_jobs_status_check
    check (status in ('pending', 'running', 'done', 'failed')),
  constraint analysis_jobs_stage_check
    check (stage is null or stage in ('ocr', 'vocabulary', 'summary', 'indexing')),
  constraint analysis_jobs_request_check
    check (jsonb_typeof(request) = 'object' and length(request::text) <= 10000),
  constraint analysis_jobs_result_check
    check (jsonb_typeof(result) = 'object' and length(result::text) <= 10000),
  constraint analysis_jobs_error_check
    check ((status = 'failed') = (error_code is not null)),
  constraint analysis_jobs_error_len_check
    check (length(error_code) <= 100 and length(error_message) <= 1000)
);

create index analysis_jobs_user_created_idx on public.analysis_jobs (user_id, created_at desc);
create index analysis_jobs_book_idx on public.analysis_jobs (book_id, user_id) where book_id is not null;
create index analysis_jobs_page_idx on public.analysis_jobs (page_id, user_id) where page_id is not null;

alter table public.analysis_jobs enable row level security;
create policy analysis_jobs_select_own on public.analysis_jobs
  for select to authenticated using (user_id = (select auth.uid()));
revoke all on public.analysis_jobs from public, anon, authenticated;
grant select on public.analysis_jobs to authenticated;


-- ---------------------------------------------------------------------
-- 3. quizzes
-- ---------------------------------------------------------------------
create table public.quiz_attempts (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references public.profiles (id) on delete cascade,
  book_id         uuid not null,
  status          text not null default 'open',     -- open -> submitted
  question_count  int  not null,
  correct_count   int,                              -- set on submit
  submission_id   uuid,                             -- set on submit
  created_at      timestamptz not null default now(),
  submitted_at    timestamptz,

  constraint quiz_attempts_id_user_key unique (id, user_id),
  constraint quiz_attempts_submission_key unique (user_id, submission_id),
  constraint quiz_attempts_book_owner_fkey
    foreign key (book_id, user_id) references public.books (id, user_id) on delete cascade,
  constraint quiz_attempts_status_check check (status in ('open', 'submitted')),
  constraint quiz_attempts_submitted_check
    check ((status = 'submitted') = (submission_id is not null and submitted_at is not null and correct_count is not null)),
  constraint quiz_attempts_count_check
    check (question_count between 1 and 50 and (correct_count is null or correct_count between 0 and question_count))
);

create index quiz_attempts_user_created_idx on public.quiz_attempts (user_id, created_at desc);
create index quiz_attempts_book_idx on public.quiz_attempts (book_id, user_id);

create table public.quiz_questions (
  id                 uuid primary key default gen_random_uuid(),
  attempt_id         uuid not null,
  user_id            uuid not null,
  position           int  not null,                 -- 1, 2, 3 ... (display order)
  word_id            bigint not null references public.words (id),
  prompt             text not null,
  choices            jsonb not null,                -- [{"id":"a","text":"..."}, ...]
  correct_choice_id  text not null,                 -- NOT readable with a user JWT

  constraint quiz_questions_attempt_owner_fkey
    foreign key (attempt_id, user_id) references public.quiz_attempts (id, user_id) on delete cascade,
  constraint quiz_questions_position_key unique (attempt_id, position),
  constraint quiz_questions_word_key unique (attempt_id, word_id),
  constraint quiz_questions_position_check check (position >= 1),
  constraint quiz_questions_prompt_check check (length(btrim(prompt)) between 1 and 1000),
  constraint quiz_questions_choices_check
    check (jsonb_typeof(choices) = 'array' and jsonb_array_length(choices) between 2 and 6)
);

create index quiz_questions_word_idx on public.quiz_questions (word_id);

create table public.quiz_answers (
  id                  bigint generated always as identity primary key,
  user_id             uuid not null,
  attempt_id          uuid not null,
  question_id         uuid not null references public.quiz_questions (id) on delete cascade,
  selected_choice_id  text,                         -- NULL = skipped (graded wrong)
  is_correct          boolean not null,
  answered_at         timestamptz not null default now(),

  constraint quiz_answers_attempt_owner_fkey
    foreign key (attempt_id, user_id) references public.quiz_attempts (id, user_id) on delete cascade,
  constraint quiz_answers_question_key unique (question_id)     -- one answer per question (= per attempt)
);

create index quiz_answers_attempt_idx on public.quiz_answers (attempt_id, user_id);

alter table public.quiz_attempts  enable row level security;
alter table public.quiz_questions enable row level security;
alter table public.quiz_answers   enable row level security;

create policy quiz_attempts_select_own on public.quiz_attempts
  for select to authenticated using (user_id = (select auth.uid()));
create policy quiz_questions_select_own on public.quiz_questions
  for select to authenticated using (user_id = (select auth.uid()));
create policy quiz_answers_select_own on public.quiz_answers
  for select to authenticated using (user_id = (select auth.uid()));

revoke all on public.quiz_attempts, public.quiz_questions, public.quiz_answers from public, anon, authenticated;
grant select on public.quiz_attempts, public.quiz_answers to authenticated;
-- every column EXCEPT correct_choice_id
grant select (id, attempt_id, user_id, position, word_id, prompt, choices) on public.quiz_questions to authenticated;


-- ---------------------------------------------------------------------
-- create_analysis_job — call when analysis starts (before OCR)
--   Same request_id + same book + same request -> existing job (is_new = false)
--   Same request_id with anything different     -> JOB_CONFLICT
-- ---------------------------------------------------------------------
create function public.create_analysis_job(
  p_request_id  uuid,
  p_book_id     uuid  default null,
  p_request     jsonb default '{}'::jsonb
)
returns table (
  job_id  uuid,
  status  text,
  is_new  boolean
)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid  uuid := public.require_user();
  v_req  jsonb := coalesce(p_request, '{}'::jsonb);
  v_job  public.analysis_jobs%rowtype;
  v_id   uuid;
begin
  if p_request_id is null then
    raise exception 'INVALID_JOB' using detail = 'request_id is required.';
  end if;
  if jsonb_typeof(v_req) <> 'object' or length(v_req::text) > 10000 then
    raise exception 'INVALID_JOB' using detail = 'request must be a JSON object up to 10,000 characters.';
  end if;
  if p_book_id is not null
     and not exists (select 1 from public.books b where b.id = p_book_id and b.user_id = v_uid) then
    raise exception 'BOOK_NOT_FOUND' using hint = 'book_id does not exist or belongs to another user.';
  end if;

  insert into public.analysis_jobs (user_id, request_id, book_id, request)
  values (v_uid, p_request_id, p_book_id, v_req)
  on conflict (user_id, request_id) do nothing
  returning id into v_id;

  if v_id is not null then
    return query select v_id, 'pending'::text, true;
    return;
  end if;

  select * into v_job from public.analysis_jobs j where j.user_id = v_uid and j.request_id = p_request_id;
  if v_job.book_id is distinct from p_book_id or v_job.request <> v_req then
    raise exception 'JOB_CONFLICT' using hint = 'this request_id was already used for a different request.';
  end if;
  return query select v_job.id, v_job.status, false;
end;
$$;


-- ---------------------------------------------------------------------
-- update_analysis_job — move a job forward
--   pending -> running | failed
--   running -> running (stage change) | done | failed
--   done / failed are final (retry = new request_id)
--   p_result is merged into the stored result.
-- ---------------------------------------------------------------------
create function public.update_analysis_job(
  p_job_id         uuid,
  p_status         text,
  p_stage          text  default null,
  p_page_id        uuid  default null,
  p_result         jsonb default null,
  p_error_code     text  default null,
  p_error_message  text  default null
)
returns table (
  job_id  uuid,
  status  text,
  stage   text
)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid  uuid := public.require_user();
  v_job  public.analysis_jobs%rowtype;
begin
  select * into v_job from public.analysis_jobs j where j.id = p_job_id and j.user_id = v_uid for update;
  if v_job.id is null then
    raise exception 'JOB_NOT_FOUND' using hint = 'job_id does not exist or belongs to another user.';
  end if;
  if p_status is null or p_status not in ('running', 'done', 'failed') then
    raise exception 'INVALID_JOB' using detail = 'status must be running, done or failed.';
  end if;
  if p_stage is not null and p_stage not in ('ocr', 'vocabulary', 'summary', 'indexing') then
    raise exception 'INVALID_JOB' using detail = 'stage must be ocr, vocabulary, summary or indexing.';
  end if;
  if v_job.status in ('done', 'failed')
     or (v_job.status = 'pending' and p_status = 'done') then
    raise exception 'INVALID_JOB_STATE' using detail = format('cannot go from %s to %s.', v_job.status, p_status);
  end if;
  if p_status = 'failed' and coalesce(btrim(p_error_code), '') = '' then
    raise exception 'INVALID_JOB' using detail = 'error_code is required when status is failed.';
  end if;
  if p_result is not null and (jsonb_typeof(p_result) <> 'object' or length((v_job.result || p_result)::text) > 10000) then
    raise exception 'INVALID_JOB' using detail = 'result must be a JSON object; total up to 10,000 characters.';
  end if;
  if length(p_error_code) > 100 or length(p_error_message) > 1000 then
    raise exception 'INVALID_JOB' using detail = 'error_code up to 100, error_message up to 1,000 characters.';
  end if;
  if p_page_id is not null then
    if v_job.page_id is not null and v_job.page_id <> p_page_id then
      raise exception 'JOB_CONFLICT' using hint = 'this job is already linked to another page.';
    end if;
    if not exists (select 1 from public.source_pages sp where sp.id = p_page_id and sp.user_id = v_uid
                     and (v_job.book_id is null or sp.book_id = v_job.book_id)) then
      raise exception 'PAGE_NOT_FOUND' using hint = 'page_id does not exist, belongs to another user, or is not in this job''s book.';
    end if;
  end if;

  update public.analysis_jobs j
     set status        = p_status,
         stage         = coalesce(p_stage, j.stage),
         page_id       = coalesce(p_page_id, j.page_id),
         result        = case when p_result is null then j.result else j.result || p_result end,
         error_code    = case when p_status = 'failed' then btrim(p_error_code) end,
         error_message = case when p_status = 'failed' then p_error_message end,
         updated_at    = now(),
         started_at    = coalesce(j.started_at, now()),
         finished_at   = case when p_status in ('done', 'failed') then now() end
   where j.id = v_job.id;

  return query select j.id, j.status, j.stage from public.analysis_jobs j where j.id = v_job.id;
end;
$$;


-- ---------------------------------------------------------------------
-- get_analysis_job — status for polling / restoring a screen
-- ---------------------------------------------------------------------
create function public.get_analysis_job(p_job_id uuid)
returns table (
  job_id         uuid,
  request_id     uuid,
  status         text,
  stage          text,
  book_id        uuid,
  page_id        uuid,
  result         jsonb,
  error_code     text,
  error_message  text,
  created_at     timestamptz,
  updated_at     timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := public.require_user();
begin
  return query
    select j.id, j.request_id, j.status, j.stage, j.book_id, j.page_id, j.result,
           j.error_code, j.error_message, j.created_at, j.updated_at
      from public.analysis_jobs j
     where j.id = p_job_id and j.user_id = v_uid;
  if not found then
    raise exception 'JOB_NOT_FOUND' using hint = 'job_id does not exist or belongs to another user.';
  end if;
end;
$$;


-- ---------------------------------------------------------------------
-- create_quiz — BACKEND ONLY (service_role key). Not callable with a user JWT.
--   p_questions: [{"word_id": 12, "prompt": "...",
--                  "choices": [{"id":"a","text":"..."}, ...],   -- 2 to 6
--                  "correct_choice_id": "a"}, ...]               -- 1 to 50
--   Every word must be in one of this user's word lists in this book.
-- ---------------------------------------------------------------------
create function public.create_quiz(
  p_user_id    uuid,
  p_book_id    uuid,
  p_questions  jsonb
)
returns table (
  attempt_id      uuid,
  question_count  int
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_attempt  uuid;
  v_q        jsonb;
  v_c        jsonb;
  v_ids      text[];
  v_word     bigint;
  v_words    bigint[] := '{}';
  v_pos      int := 0;
begin
  if p_user_id is null or not exists (select 1 from public.books b where b.id = p_book_id and b.user_id = p_user_id) then
    raise exception 'BOOK_NOT_FOUND' using hint = 'book_id does not exist or belongs to another user.';
  end if;
  if p_questions is null or jsonb_typeof(p_questions) <> 'array'
     or jsonb_array_length(p_questions) not between 1 and 50 then
    raise exception 'INVALID_QUIZ' using detail = 'questions must be a JSON array of 1 to 50 items.';
  end if;

  insert into public.quiz_attempts (user_id, book_id, question_count)
  values (p_user_id, p_book_id, jsonb_array_length(p_questions))
  returning id into v_attempt;

  for v_q in select * from jsonb_array_elements(p_questions) loop
    v_pos := v_pos + 1;
    if jsonb_typeof(v_q) <> 'object'
       or jsonb_typeof(v_q->'word_id') <> 'number'
       or jsonb_typeof(v_q->'prompt') <> 'string'
       or jsonb_typeof(v_q->'choices') <> 'array'
       or jsonb_typeof(v_q->'correct_choice_id') <> 'string' then
      raise exception 'INVALID_QUIZ' using detail = format('question %s needs word_id, prompt, choices, correct_choice_id.', v_pos);
    end if;

    v_word := (v_q->>'word_id')::bigint;
    if v_word = any (v_words) then
      raise exception 'INVALID_QUIZ' using detail = format('word_id %s appears twice.', v_word);
    end if;
    v_words := v_words || v_word;
    if not exists (select 1 from public.vocab_entries ve
                     join public.vocab_lists vl on vl.id = ve.list_id
                     join public.source_pages sp on sp.id = vl.page_id
                    where ve.word_id = v_word and vl.user_id = p_user_id and sp.book_id = p_book_id) then
      raise exception 'INVALID_QUIZ' using detail = format('word_id %s is not in this book''s word lists.', v_word);
    end if;

    if length(btrim(v_q->>'prompt')) not between 1 and 1000
       or jsonb_array_length(v_q->'choices') not between 2 and 6 then
      raise exception 'INVALID_QUIZ' using detail = format('question %s: prompt 1-1,000 chars, 2 to 6 choices.', v_pos);
    end if;
    v_ids := '{}';
    for v_c in select * from jsonb_array_elements(v_q->'choices') loop
      if jsonb_typeof(v_c) <> 'object' or jsonb_typeof(v_c->'id') <> 'string' or jsonb_typeof(v_c->'text') <> 'string'
         or length(v_c->>'id') not between 1 and 50 or length(btrim(v_c->>'text')) not between 1 and 500
         or (v_c->>'id') = any (v_ids) then
        raise exception 'INVALID_QUIZ' using detail = format('question %s: each choice needs a unique id (1-50) and text (1-500).', v_pos);
      end if;
      v_ids := v_ids || (v_c->>'id');
    end loop;
    if not ((v_q->>'correct_choice_id') = any (v_ids)) then
      raise exception 'INVALID_QUIZ' using detail = format('question %s: correct_choice_id is not one of the choices.', v_pos);
    end if;

    insert into public.quiz_questions (attempt_id, user_id, position, word_id, prompt, choices, correct_choice_id)
    values (v_attempt, p_user_id, v_pos, v_word, btrim(v_q->>'prompt'),
            (select jsonb_agg(jsonb_build_object('id', c->>'id', 'text', btrim(c->>'text')))
               from jsonb_array_elements(v_q->'choices') c),
            v_q->>'correct_choice_id');
  end loop;

  return query select v_attempt, v_pos;
end;
$$;


-- ---------------------------------------------------------------------
-- get_quiz — questions for the app. The answer is hidden until submitted.
-- ---------------------------------------------------------------------
create function public.get_quiz(p_attempt_id uuid)
returns table (
  attempt_id          uuid,
  book_id             uuid,
  attempt_status      text,
  question_id         uuid,
  question_no         int,
  word_id             bigint,
  prompt              text,
  choices             jsonb,
  selected_choice_id  text,       -- NULL until submitted
  correct_choice_id   text,       -- NULL until submitted
  is_correct          boolean     -- NULL until submitted
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := public.require_user();
begin
  if not exists (select 1 from public.quiz_attempts a where a.id = p_attempt_id and a.user_id = v_uid) then
    raise exception 'QUIZ_NOT_FOUND' using hint = 'attempt_id does not exist or belongs to another user.';
  end if;
  return query
    select a.id, a.book_id, a.status, q.id, q.position, q.word_id, q.prompt, q.choices,
           ans.selected_choice_id,
           case when a.status = 'submitted' then q.correct_choice_id end,
           ans.is_correct
      from public.quiz_attempts a
      join public.quiz_questions q on q.attempt_id = a.id
      left join public.quiz_answers ans on ans.question_id = q.id
     where a.id = p_attempt_id and a.user_id = v_uid
     order by q.position;
end;
$$;


-- ---------------------------------------------------------------------
-- submit_quiz — submit ALL answers of one attempt at once
--   p_answers: [{"question_id":"...", "selected_choice_id":"a"}, ...]
--              every question exactly once; order does not matter;
--              selected_choice_id null = skipped (graded wrong)
--   Check order: same submission_id first (stored result or SUBMISSION_CONFLICT),
--                then ALREADY_ANSWERED.
--   One call = one transaction: answers + attempt + user_words review state.
-- ---------------------------------------------------------------------
create function public.submit_quiz(
  p_attempt_id     uuid,
  p_submission_id  uuid,
  p_answers        jsonb
)
returns table (
  question_id         uuid,
  word_id             bigint,
  selected_choice_id  text,
  correct_choice_id   text,
  is_correct          boolean,
  correct_count       int,
  question_count      int,
  is_new              boolean
)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid      uuid := public.require_user();
  v_attempt  public.quiz_attempts%rowtype;
  v_other    uuid;
  v_item     jsonb;
  v_qids     uuid[] := '{}';
  v_qid      uuid;
  v_new      jsonb := '{}'::jsonb;   -- {question_id: selected_choice_id or null}
  v_stored   jsonb;
  v_correct  int;
begin
  if p_submission_id is null then
    raise exception 'INVALID_ANSWERS' using detail = 'submission_id is required.';
  end if;
  if p_answers is null or jsonb_typeof(p_answers) <> 'array' or jsonb_array_length(p_answers) = 0 then
    raise exception 'INVALID_ANSWERS' using detail = 'answers must be a non-empty JSON array.';
  end if;

  -- parse: [{question_id, selected_choice_id}] -> {question_id: choice}
  for v_item in select * from jsonb_array_elements(p_answers) loop
    if jsonb_typeof(v_item) <> 'object' or jsonb_typeof(v_item->'question_id') <> 'string'
       or coalesce(jsonb_typeof(v_item->'selected_choice_id'), 'null') not in ('string', 'null') then
      raise exception 'INVALID_ANSWERS' using detail = 'each answer needs question_id (string) and selected_choice_id (string or null).';
    end if;
    begin
      v_qid := (v_item->>'question_id')::uuid;
    exception when others then
      raise exception 'INVALID_ANSWERS' using detail = 'question_id must be a UUID.';
    end;
    if v_qid = any (v_qids) then
      raise exception 'INVALID_ANSWERS' using detail = 'the same question_id appears twice.';
    end if;
    v_qids := v_qids || v_qid;
    v_new := v_new || jsonb_build_object(v_qid::text, coalesce(v_item->'selected_choice_id', 'null'::jsonb));
  end loop;

  -- 1. this submission_id already used for ANOTHER attempt -> conflict
  select a.id into v_other from public.quiz_attempts a
   where a.user_id = v_uid and a.submission_id = p_submission_id;
  if v_other is not null and v_other <> p_attempt_id then
    raise exception 'SUBMISSION_CONFLICT' using hint = 'this submission_id was used for a different quiz attempt.';
  end if;

  -- 2. lock the attempt (a resend waits here until the first call finishes)
  select * into v_attempt from public.quiz_attempts a
   where a.id = p_attempt_id and a.user_id = v_uid for update;
  if v_attempt.id is null then
    raise exception 'QUIZ_NOT_FOUND' using hint = 'attempt_id does not exist or belongs to another user.';
  end if;

  -- 3. already submitted
  if v_attempt.status = 'submitted' then
    if v_attempt.submission_id <> p_submission_id then
      raise exception 'ALREADY_ANSWERED' using hint = 'this attempt was already submitted; start a new attempt to study again.';
    end if;
    select jsonb_object_agg(ans.question_id::text, coalesce(to_jsonb(ans.selected_choice_id), 'null'::jsonb))
      into v_stored
      from public.quiz_answers ans where ans.attempt_id = v_attempt.id;
    if v_stored <> v_new then
      raise exception 'SUBMISSION_CONFLICT' using hint = 'same submission_id with different answers.';
    end if;
    return query
      select q.id, q.word_id, ans.selected_choice_id, q.correct_choice_id, ans.is_correct,
             v_attempt.correct_count, v_attempt.question_count, false
        from public.quiz_questions q
        join public.quiz_answers ans on ans.question_id = q.id
       where q.attempt_id = v_attempt.id
       order by q.position;
    return;
  end if;

  -- 4. answers must cover exactly this attempt's questions, with valid choices
  if (select count(*) from public.quiz_questions q where q.attempt_id = v_attempt.id) <> cardinality(v_qids)
     or exists (select 1 from unnest(v_qids) x(id)
                 where not exists (select 1 from public.quiz_questions q where q.id = x.id and q.attempt_id = v_attempt.id)) then
    raise exception 'INVALID_ANSWERS' using detail = 'answer every question of this attempt exactly once.';
  end if;
  if exists (select 1 from public.quiz_questions q
              where q.attempt_id = v_attempt.id
                and jsonb_typeof(v_new->(q.id::text)) = 'string'
                and not exists (select 1 from jsonb_array_elements(q.choices) c where c->>'id' = v_new->>(q.id::text))) then
    raise exception 'INVALID_ANSWERS' using detail = 'selected_choice_id is not one of the choices.';
  end if;

  -- 5. grade + save answers
  insert into public.quiz_answers (user_id, attempt_id, question_id, selected_choice_id, is_correct)
  select v_uid, v_attempt.id, q.id, v_new->>(q.id::text),
         coalesce(v_new->>(q.id::text) = q.correct_choice_id, false)
    from public.quiz_questions q
   where q.attempt_id = v_attempt.id;

  select count(*) filter (where ans.is_correct) into v_correct
    from public.quiz_answers ans where ans.attempt_id = v_attempt.id;

  begin
    update public.quiz_attempts a
       set status = 'submitted', submission_id = p_submission_id,
           correct_count = v_correct, submitted_at = now()
     where a.id = v_attempt.id;
  exception when unique_violation then
    raise exception 'SUBMISSION_CONFLICT' using hint = 'this submission_id was used for a different quiz attempt.';
  end;

  -- 6. review state per word
  insert into public.user_words as uw
         (user_id, word_id, correct_count, wrong_count, review_stage, last_reviewed_at, next_review_at)
  select v_uid, q.word_id,
         case when ans.is_correct then 1 else 0 end,
         case when ans.is_correct then 0 else 1 end,
         case when ans.is_correct then 1 else 0 end,
         now(),
         now() + public.review_interval(case when ans.is_correct then 1 else 0 end)
    from public.quiz_questions q
    join public.quiz_answers ans on ans.question_id = q.id
   where q.attempt_id = v_attempt.id
  on conflict (user_id, word_id) do update
     set correct_count    = uw.correct_count + excluded.correct_count,
         wrong_count      = uw.wrong_count + excluded.wrong_count,
         review_stage     = case when excluded.correct_count = 1 then least(uw.review_stage + 1, 4) else 0 end,
         last_reviewed_at = excluded.last_reviewed_at,
         next_review_at   = now() + public.review_interval(
                              case when excluded.correct_count = 1 then least(uw.review_stage + 1, 4) else 0 end),
         last_seen_at     = now();

  return query
    select q.id, q.word_id, ans.selected_choice_id, q.correct_choice_id, ans.is_correct,
           v_correct, v_attempt.question_count, true
      from public.quiz_questions q
      join public.quiz_answers ans on ans.question_id = q.id
     where q.attempt_id = v_attempt.id
     order by q.position;
end;
$$;


-- ---------------------------------------------------------------------
-- get_review_words — words due for review (next_review_at <= now)
--   p_book_id given -> only words that are in that book's word lists
-- ---------------------------------------------------------------------
create function public.get_review_words(
  p_book_id  uuid default null,
  p_limit    int  default 20
)
returns table (
  word_id           bigint,
  lemma             text,
  language          text,
  correct_count     int,
  wrong_count       int,
  review_stage      int,
  last_reviewed_at  timestamptz,
  next_review_at    timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := public.require_user();
begin
  if p_limit is null or p_limit not between 1 and 100 then
    raise exception 'INVALID_SETTINGS' using detail = 'p_limit must be 1 to 100.';
  end if;
  if p_book_id is not null
     and not exists (select 1 from public.books b where b.id = p_book_id and b.user_id = v_uid) then
    raise exception 'BOOK_NOT_FOUND' using hint = 'book_id does not exist or belongs to another user.';
  end if;

  return query
    select uw.word_id, w.lemma, w.language, uw.correct_count, uw.wrong_count, uw.review_stage,
           uw.last_reviewed_at, uw.next_review_at
      from public.user_words uw
      join public.words w on w.id = uw.word_id
     where uw.user_id = v_uid
       and uw.status = 'learning'
       and uw.next_review_at <= now()
       and (p_book_id is null or exists (
             select 1 from public.vocab_entries ve
               join public.vocab_lists vl on vl.id = ve.list_id
               join public.source_pages sp on sp.id = vl.page_id
              where ve.word_id = uw.word_id and vl.user_id = v_uid and sp.book_id = p_book_id))
     order by uw.next_review_at
     limit p_limit;
end;
$$;


-- ---------------------------------------------------------------------
-- Book delete: remove review history of words that exist ONLY in this book.
--   Runs BEFORE the delete, while the book's word lists still exist.
--   A word that is also in another book, or in a page without a book, is kept.
-- ---------------------------------------------------------------------
create function public.cleanup_words_on_book_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.user_words uw
   where uw.user_id = old.user_id
     and uw.word_id in (
           select ve.word_id from public.vocab_entries ve
             join public.vocab_lists vl on vl.id = ve.list_id
             join public.source_pages sp on sp.id = vl.page_id
            where vl.user_id = old.user_id and sp.book_id = old.id)
     and not exists (
           select 1 from public.vocab_entries ve
             join public.vocab_lists vl on vl.id = ve.list_id
             join public.source_pages sp on sp.id = vl.page_id
            where ve.word_id = uw.word_id and vl.user_id = old.user_id
              and sp.book_id is distinct from old.id);
  return old;
end;
$$;

revoke all on function public.cleanup_words_on_book_delete() from public, anon, authenticated;

create trigger books_cleanup_words
  before delete on public.books
  for each row execute function public.cleanup_words_on_book_delete();


-- ---------------------------------------------------------------------
-- permissions
-- ---------------------------------------------------------------------
revoke all on function public.review_interval(int) from public, anon, authenticated;
revoke all on function public.create_analysis_job(uuid, uuid, jsonb) from public, anon;
revoke all on function public.update_analysis_job(uuid, text, text, uuid, jsonb, text, text) from public, anon;
revoke all on function public.get_analysis_job(uuid) from public, anon;
revoke all on function public.create_quiz(uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.get_quiz(uuid) from public, anon;
revoke all on function public.submit_quiz(uuid, uuid, jsonb) from public, anon;
revoke all on function public.get_review_words(uuid, int) from public, anon;

grant execute on function public.create_analysis_job(uuid, uuid, jsonb) to authenticated;
grant execute on function public.update_analysis_job(uuid, text, text, uuid, jsonb, text, text) to authenticated;
grant execute on function public.get_analysis_job(uuid) to authenticated;
grant execute on function public.create_quiz(uuid, uuid, jsonb) to service_role;   -- backend only
grant execute on function public.get_quiz(uuid) to authenticated;
grant execute on function public.submit_quiz(uuid, uuid, jsonb) to authenticated;
grant execute on function public.get_review_words(uuid, int) to authenticated;