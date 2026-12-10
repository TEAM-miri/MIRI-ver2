-- =====================================================================
-- MIRI v2 — word details, learning language, Q&A logs, study streak
-- Save as: database/supabase/migrations/<timestamp>_words_qa.sql
-- Requirements: DB-01 (learning language), DB-04 (pos / source position),
--               DB-05 (streak), DB-06 (Q&A log + source paragraphs)
--
--  * vocab_entries.position stays the DISPLAY order. The place the word
--    appears in the page is stored separately in source_offset.
--  * pos (part of speech) is stored separately. The LLM sends it as "pos"
--    in each entry; older cached results simply have no pos (NULL).
--  * source_offset = 0-based character index (Unicode code points, same as
--    Python str index) of surface_form in confirmed_text. The AI may send it;
--    the DB keeps it only if the text at that position really is surface_form,
--    otherwise it uses the first place the word appears (NULL if not found).
--  * Q&A history is kept when a page gets a new version; each source says
--    which version it came from and whether that version is still the latest.
--  * Analysis jobs with no update for 15 minutes count as dead: they are
--    marked failed (JOB_TIMEOUT) when read, or by the backend sweep function.
--  * Q&A log = question + answer + the paragraphs the answer used. Page
--    number / version are taken from the DB, not from the client.
--  * Streak = consecutive days (Korea time) with at least one submitted quiz.
--
-- Additive only: db_contract_version stays 2.
-- =====================================================================


-- ---------------------------------------------------------------------
-- 1. vocab_entries: part of speech + position in the page text
-- ---------------------------------------------------------------------
alter table public.vocab_entries
  add column pos            text,       -- e.g. noun, verb, adjective (lowercase)
  add column source_offset  int;        -- 0-based character index of surface_form in confirmed_text

alter table public.vocab_entries
  add constraint vocab_entries_pos_check
    check (pos is null or (pos = lower(btrim(pos)) and length(pos) between 1 and 30)),
  add constraint vocab_entries_source_offset_check
    check (source_offset is null or source_offset >= 0);


-- ---------------------------------------------------------------------
-- 2. profiles: learning language (language of the books the user studies)
-- ---------------------------------------------------------------------
alter table public.profiles
  add column learning_language text;

alter table public.profiles
  add constraint profiles_learning_language_check
    check (learning_language is null or learning_language in ('en', 'ko', 'ja'));

grant update (learning_language) on public.profiles to authenticated;


-- ---------------------------------------------------------------------
-- 3. create_vocab_list — same signature and behavior as before, plus:
--    reads optional "pos" from each entry, stores pos + source_offset
-- ---------------------------------------------------------------------
create or replace function public.create_vocab_list(
  p_page_id           uuid,
  p_llm_model         text,
  p_prompt_version    text,
  p_entries           jsonb default null,
  p_meaning_language  text  default null,
  p_level             text  default null,
  p_requested_count   int   default null,
  p_title             text  default null
)
returns table (
  list_id        uuid,
  generation_id  uuid,
  entry_count    int,
  cache_hit      boolean
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid       uuid := public.require_user();
  v_page      public.source_pages%rowtype;
  v_set       record;
  v_gen_id    uuid;
  v_hit       boolean := false;
  v_entries   jsonb;
  v_clean     jsonb := '[]'::jsonb;
  v_seen      text[] := '{}';
  v_item      jsonb;
  v_idx       int := 0;
  v_lemma     text;
  v_reading   text;
  v_surface   text;
  v_meaning   text;
  v_example   text;
  v_check     text;
  v_key       text;
  v_norm_page text;
  v_list_id   uuid;
  v_title     text;
  v_word_id   bigint;
  v_pos       int := 0;
  v_wpos      text;
  v_off       int;
begin
  select * into v_page from public.source_pages sp
   where sp.id = p_page_id and sp.user_id = v_uid for update;
  if not found then
    raise exception 'PAGE_NOT_FOUND' using hint = 'page_id does not exist or belongs to another user.';
  end if;

  if coalesce(btrim(p_llm_model), '') = '' or coalesce(btrim(p_prompt_version), '') = '' then
    raise exception 'MISSING_MODEL_INFO' using hint = 'p_llm_model and p_prompt_version are required.';
  end if;

  if coalesce(btrim(p_llm_model), '') = '' or coalesce(btrim(p_prompt_version), '') = ''
     or length(p_llm_model) > 200 or length(p_prompt_version) > 200 then
    raise exception 'MISSING_MODEL_INFO';
  end if;

  select * into v_set from public.resolve_settings(v_uid, p_meaning_language, p_level, p_requested_count);

  -- 1) shared cache lookup
  select g.id into v_gen_id from public.llm_generations g
   where g.user_id = v_uid
     and g.content_hash     = v_page.content_hash
     and g.language         = v_page.language
     and g.meaning_language = v_set.meaning_language
     and g.level            = v_set.level
     and g.requested_count  = v_set.requested_count
     and g.llm_model        = p_llm_model
     and g.prompt_version   = p_prompt_version;

  if v_gen_id is not null then
    v_hit := true;
  else
    -- 2) validate + clean the LLM output
    if p_entries is null or jsonb_typeof(p_entries) <> 'array' then
      raise exception 'INVALID_ENTRIES' using hint = 'p_entries must be a JSON array (cache miss).';
    end if;

    if jsonb_array_length(p_entries) > 50 then
      raise exception 'INVALID_ENTRIES';
    end if;

    v_norm_page := public.normalize_text(v_page.confirmed_text);

    for v_item in select value from jsonb_array_elements(p_entries) loop
      v_idx := v_idx + 1;
      if jsonb_typeof(v_item) <> 'object' then
        raise exception 'INVALID_ENTRY' using detail = format('entry %s is not an object', v_idx);
      end if;

      if exists (
        select 1 from unnest(array['lemma','surface_form','context_meaning','example_sentence']) k
        where jsonb_typeof(v_item->k) is distinct from 'string'
           or public.normalize_text(v_item->>k) = ''
           or length(v_item->>k) > 15000
      ) or (v_item ? 'reading' and jsonb_typeof(v_item->'reading') not in ('string', 'null'))
        or (v_item ? 'pos' and jsonb_typeof(v_item->'pos') not in ('string', 'null'))
        or length(v_item->>'pos') > 30
        or (v_item ? 'source_offset' and jsonb_typeof(v_item->'source_offset') not in ('number', 'null')) then
        raise exception 'INVALID_ENTRY';
      end if;

      v_lemma   := lower(btrim(normalize(coalesce(v_item->>'lemma', ''), NFKC)));
      v_surface := btrim(coalesce(v_item->>'surface_form', ''));
      v_meaning := btrim(coalesce(v_item->>'context_meaning', ''));
      v_example := btrim(coalesce(v_item->>'example_sentence', ''));
      v_reading := nullif(btrim(coalesce(v_item->>'reading', '')), '');
      v_check   := coalesce(v_item->>'meaning_check', 'unchecked');
      v_wpos    := nullif(lower(btrim(coalesce(v_item->>'pos', ''))), '');
      -- AI offset kept only if the page text at that position is the word itself
      v_off     := case when jsonb_typeof(v_item->'source_offset') = 'number'
                         and (v_item->>'source_offset') ~ '^[0-9]+$'
                         and lower(substr(v_page.confirmed_text, (v_item->>'source_offset')::int + 1, char_length(v_surface)))
                             = lower(v_surface)
                        then (v_item->>'source_offset')::int end;
      if v_off is null then
        v_off := nullif(strpos(lower(v_page.confirmed_text), lower(v_surface)), 0) - 1;
      end if;

      if v_lemma = '' or v_surface = '' or v_meaning = '' or v_example = '' then
        raise exception 'INVALID_ENTRY'
          using detail = format('entry %s: lemma, surface_form, context_meaning, example_sentence are required', v_idx);
      end if;
      if v_check not in ('unchecked', 'pass', 'fail') then
        raise exception 'INVALID_ENTRY'
          using detail = format('entry %s: meaning_check must be unchecked, pass or fail', v_idx);
      end if;

      v_check := 'unchecked';

      if v_page.language <> 'ja' then
        v_reading := null;                       -- reading only exists for Japanese
      end if;

      continue when jsonb_array_length(v_clean) >= v_set.requested_count;
      v_key := jsonb_build_array(v_lemma, v_reading)::text;
      continue when v_key = any (v_seen);        -- duplicate lemma: keep the first
      v_seen := v_seen || v_key;

      v_clean := v_clean || jsonb_build_object(
        'lemma',            v_lemma,
        'reading',          v_reading,
        'surface_form',     v_surface,
        'context_meaning',  v_meaning,
        'example_sentence', v_example,
        'in_source',        strpos(v_norm_page, public.normalize_text(v_example)) > 0,
        'meaning_check',    v_check,
        'pos',              v_wpos,
        'source_offset',    v_off
      );

      -- Continue validating the remaining supplied entries even after the output limit.
    end loop;

    if jsonb_array_length(v_clean) = 0 then
      raise exception 'NO_VALID_ENTRIES' using hint = 'The LLM returned no usable words for this page.';
    end if;

    -- 3) store in the shared cache (another request may have just stored it)
    insert into public.llm_generations
      (user_id, content_hash, language, meaning_language, level, requested_count, llm_model, prompt_version, entries)
    values
      (v_uid, v_page.content_hash, v_page.language, v_set.meaning_language, v_set.level,
       v_set.requested_count, p_llm_model, p_prompt_version, v_clean)
    on conflict on constraint llm_generations_cache_key do nothing
    returning id into v_gen_id;

    if v_gen_id is null then
      v_hit := true;
      select g.id into v_gen_id from public.llm_generations g
       where g.user_id = v_uid
     and g.content_hash     = v_page.content_hash
         and g.language         = v_page.language
         and g.meaning_language = v_set.meaning_language
         and g.level            = v_set.level
         and g.requested_count  = v_set.requested_count
         and g.llm_model        = p_llm_model
         and g.prompt_version   = p_prompt_version;
    end if;
  end if;

  -- 4) the user's list (same page + same result => return the existing list)
  select vl.id into v_list_id from public.vocab_lists vl
   where vl.page_id = v_page.id and vl.generation_id = v_gen_id;

  if v_list_id is not null then
    return query
      select v_list_id, v_gen_id, (select count(*)::int from public.vocab_entries e where e.list_id = v_list_id), v_hit;
    return;
  end if;

  v_title := coalesce(nullif(btrim(p_title), ''), to_char(now(), 'YYYY-MM-DD HH24:MI') || ' 단어장');

  insert into public.vocab_lists (user_id, page_id, generation_id, title)
  values (v_uid, v_page.id, v_gen_id, v_title)
  returning id into v_list_id;

  -- 5) copy entries into the user's list, creating shared words as needed
  select g.entries into v_entries from public.llm_generations g where g.id = v_gen_id;

  for v_item in select value from jsonb_array_elements(v_entries) loop
    v_pos := v_pos + 1;
    v_reading := v_item->>'reading';

    insert into public.words (language, lemma, reading)
    values (v_page.language, v_item->>'lemma', v_reading)
    on conflict on constraint words_language_lemma_reading_key do nothing
    returning id into v_word_id;

    if v_word_id is null then
      select w.id into v_word_id from public.words w
       where w.language = v_page.language
         and w.lemma = v_item->>'lemma'
         and w.reading is not distinct from v_reading;
    end if;

    -- stored offset (checked when cached); older cache rows: first place the word appears
    v_off := case when v_item ? 'source_offset' then (v_item->>'source_offset')::int
                  else nullif(strpos(lower(v_page.confirmed_text), lower(v_item->>'surface_form')), 0) - 1 end;

    insert into public.vocab_entries
      (list_id, word_id, surface_form, context_meaning, example_sentence, position, in_source, meaning_check,
       pos, source_offset)
    values
      (v_list_id, v_word_id, v_item->>'surface_form', v_item->>'context_meaning',
       v_item->>'example_sentence', v_pos, (v_item->>'in_source')::boolean, v_item->>'meaning_check',
       v_item->>'pos', v_off);
  end loop;

  return query select v_list_id, v_gen_id, v_pos, v_hit;
end;
$$;

-- ---------------------------------------------------------------------
-- 4. Q&A logs
-- ---------------------------------------------------------------------
create table public.qa_logs (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references public.profiles (id) on delete cascade,
  request_id   uuid not null,                     -- same on resend
  book_id      uuid not null,
  question     text not null,
  answer       text not null,
  llm_model    text not null,
  created_at   timestamptz not null default now(),

  constraint qa_logs_id_user_key unique (id, user_id),
  constraint qa_logs_request_key unique (user_id, request_id),
  constraint qa_logs_book_owner_fkey
    foreign key (book_id, user_id) references public.books (id, user_id) on delete cascade,
  constraint qa_logs_question_check check (length(btrim(question)) between 1 and 2000),
  constraint qa_logs_answer_check   check (length(btrim(answer)) between 1 and 20000),
  constraint qa_logs_model_check    check (length(btrim(llm_model)) between 1 and 200)
);

create index qa_logs_book_created_idx on public.qa_logs (book_id, user_id, created_at desc);

create table public.qa_log_sources (
  qa_id         uuid   not null,
  user_id       uuid   not null,
  rank          int    not null,                  -- 1 = first source shown
  paragraph_id  bigint references public.page_chunks (id) on delete set null,
  page_id       uuid,                             -- snapshot (kept even if the paragraph is gone)
  page_number   int,
  version       int,
  similarity    double precision,

  primary key (qa_id, rank),
  constraint qa_log_sources_qa_owner_fkey
    foreign key (qa_id, user_id) references public.qa_logs (id, user_id) on delete cascade,
  constraint qa_log_sources_rank_check check (rank between 1 and 20)
);

create index qa_log_sources_paragraph_idx on public.qa_log_sources (paragraph_id) where paragraph_id is not null;

alter table public.qa_logs        enable row level security;
alter table public.qa_log_sources enable row level security;
create policy qa_logs_select_own on public.qa_logs
  for select to authenticated using (user_id = (select auth.uid()));
create policy qa_log_sources_select_own on public.qa_log_sources
  for select to authenticated using (user_id = (select auth.uid()));
revoke all on public.qa_logs, public.qa_log_sources from public, anon, authenticated;
grant select on public.qa_logs, public.qa_log_sources to authenticated;


-- ---------------------------------------------------------------------
-- save_qa_log — call after the answer is generated
--   p_sources: [{"paragraph_id": 12, "similarity": 0.83}, ...]  (0 to 20, in display order)
--              paragraph_id comes from match_book_paragraphs; it must be in this book.
--   Same request_id + same content -> existing qa_id (is_new = false)
--   Same request_id with different content -> QA_CONFLICT
-- ---------------------------------------------------------------------
create function public.save_qa_log(
  p_request_id  uuid,
  p_book_id     uuid,
  p_question    text,
  p_answer      text,
  p_llm_model   text,
  p_sources     jsonb default '[]'::jsonb
)
returns table (
  qa_id         uuid,
  source_count  int,
  is_new        boolean
)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid    uuid := public.require_user();
  v_src    jsonb := coalesce(p_sources, '[]'::jsonb);
  v_item   jsonb;
  v_ids    bigint[] := '{}';
  v_pid    bigint;
  v_old    public.qa_logs%rowtype;
  v_oldsrc jsonb;
  v_newsrc jsonb := '[]'::jsonb;
  v_id     uuid;
  v_rank   int := 0;
begin
  if p_request_id is null then
    raise exception 'INVALID_QA' using detail = 'request_id is required.';
  end if;
  if not exists (select 1 from public.books b where b.id = p_book_id and b.user_id = v_uid) then
    raise exception 'BOOK_NOT_FOUND' using hint = 'book_id does not exist or belongs to another user.';
  end if;
  if p_question is null or length(btrim(p_question)) not between 1 and 2000
     or p_answer is null or length(btrim(p_answer)) not between 1 and 20000 then
    raise exception 'INVALID_QA' using detail = 'question 1-2,000 and answer 1-20,000 characters.';
  end if;
  if coalesce(btrim(p_llm_model), '') = '' or length(p_llm_model) > 200 then
    raise exception 'MISSING_MODEL_INFO';
  end if;
  if jsonb_typeof(v_src) <> 'array' or jsonb_array_length(v_src) > 20 then
    raise exception 'INVALID_QA' using detail = 'sources must be a JSON array of 0 to 20 items.';
  end if;

  for v_item in select * from jsonb_array_elements(v_src) loop
    if jsonb_typeof(v_item) <> 'object' or jsonb_typeof(v_item->'paragraph_id') <> 'number'
       or coalesce(jsonb_typeof(v_item->'similarity'), 'null') not in ('number', 'null') then
      raise exception 'INVALID_QA' using detail = 'each source needs paragraph_id (number) and similarity (number or null).';
    end if;
    v_pid := (v_item->>'paragraph_id')::bigint;
    if v_pid = any (v_ids) then
      raise exception 'INVALID_QA' using detail = 'the same paragraph_id appears twice.';
    end if;
    v_ids := v_ids || v_pid;
    if not exists (select 1 from public.page_chunks c join public.source_pages sp on sp.id = c.page_id
                    where c.id = v_pid and c.user_id = v_uid and sp.book_id = p_book_id) then
      raise exception 'INVALID_QA' using detail = format('paragraph %s is not in this book.', v_pid);
    end if;
    v_newsrc := v_newsrc || jsonb_build_array(jsonb_build_array(v_pid, (v_item->>'similarity')::double precision));
  end loop;

  insert into public.qa_logs (user_id, request_id, book_id, question, answer, llm_model)
  values (v_uid, p_request_id, p_book_id, btrim(p_question), btrim(p_answer), btrim(p_llm_model))
  on conflict (user_id, request_id) do nothing
  returning id into v_id;

  if v_id is null then
    select * into v_old from public.qa_logs q where q.user_id = v_uid and q.request_id = p_request_id;
    select coalesce(jsonb_agg(jsonb_build_array(s.paragraph_id, s.similarity) order by s.rank), '[]'::jsonb)
      into v_oldsrc from public.qa_log_sources s where s.qa_id = v_old.id;
    if v_old.book_id <> p_book_id or v_old.question <> btrim(p_question) or v_old.answer <> btrim(p_answer)
       or v_old.llm_model <> btrim(p_llm_model) or v_oldsrc <> v_newsrc then
      raise exception 'QA_CONFLICT' using hint = 'this request_id was already used for a different Q&A.';
    end if;
    return query select v_old.id, jsonb_array_length(v_oldsrc), false;
    return;
  end if;

  foreach v_pid in array v_ids loop
    v_rank := v_rank + 1;
    insert into public.qa_log_sources (qa_id, user_id, rank, paragraph_id, page_id, page_number, version, similarity)
    select v_id, v_uid, v_rank, c.id, sp.id, sp.page_number, sp.version, (v_newsrc->(v_rank - 1)->>1)::double precision
      from public.page_chunks c join public.source_pages sp on sp.id = c.page_id
     where c.id = v_pid;
  end loop;

  return query select v_id, v_rank, true;
end;
$$;


-- ---------------------------------------------------------------------
-- get_qa_logs — Q&A history of one book, newest first, with sources
--   sources: [{"rank":1,"paragraph_id":12,"page_id":"...","page_number":3,
--              "version":1,"similarity":0.83,"content":"..."}]
--   content is NULL if that paragraph was deleted.
--   is_latest = false when the page has a newer version now (history is kept).
--   Paging: pass the created_at of the last row as p_before.
-- ---------------------------------------------------------------------
create function public.get_qa_logs(
  p_book_id  uuid,
  p_limit    int default 20,
  p_before   timestamptz default null
)
returns table (
  qa_id       uuid,
  question    text,
  answer      text,
  llm_model   text,
  created_at  timestamptz,
  sources     jsonb
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := public.require_user();
begin
  if not exists (select 1 from public.books b where b.id = p_book_id and b.user_id = v_uid) then
    raise exception 'BOOK_NOT_FOUND' using hint = 'book_id does not exist or belongs to another user.';
  end if;
  if p_limit is null or p_limit not between 1 and 100 then
    raise exception 'INVALID_SETTINGS' using detail = 'p_limit must be 1 to 100.';
  end if;

  return query
    select q.id, q.question, q.answer, q.llm_model, q.created_at,
           coalesce((select jsonb_agg(jsonb_build_object(
                       'rank', s.rank, 'paragraph_id', s.paragraph_id, 'page_id', s.page_id,
                       'page_number', s.page_number, 'version', s.version,
                       'similarity', s.similarity, 'content', c.content,
                       'is_latest', sp.id is not null and not exists (
                          select 1 from public.source_pages n
                           where n.book_id = sp.book_id and n.page_number = sp.page_number and n.version > sp.version)
                       ) order by s.rank)
                       from public.qa_log_sources s
                       left join public.page_chunks c on c.id = s.paragraph_id
                       left join public.source_pages sp on sp.id = s.page_id
                      where s.qa_id = q.id), '[]'::jsonb)
      from public.qa_logs q
     where q.user_id = v_uid and q.book_id = p_book_id
       and (p_before is null or q.created_at < p_before)
     order by q.created_at desc
     limit p_limit;
end;
$$;


-- ---------------------------------------------------------------------
-- get_study_streak — consecutive study days (Korea time)
--   A day counts if at least one quiz was submitted that day.
--   The streak is still alive if the last study day is today or yesterday.
-- ---------------------------------------------------------------------
create function public.get_study_streak()
returns table (
  current_streak   int,
  longest_streak   int,
  studied_today    boolean,
  last_study_date  date
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := public.require_user();
  v_today  date := (now() at time zone 'Asia/Seoul')::date;
begin
  return query
  with days as (
    select distinct (a.submitted_at at time zone 'Asia/Seoul')::date as d
      from public.quiz_attempts a
     where a.user_id = v_uid and a.status = 'submitted'
  ), runs as (
    select d, d - (row_number() over (order by d))::int as grp from days
  ), streaks as (
    select max(d) as last_d, count(*)::int as len from runs group by grp
  )
  select coalesce((select s.len from streaks s where s.last_d >= v_today - 1 order by s.last_d desc limit 1), 0),
         coalesce((select max(s.len) from streaks s), 0),
         exists (select 1 from days where d = v_today),
         (select max(d) from days);
end;
$$;

-- ---------------------------------------------------------------------
-- get_vocab_list_settings — the settings a saved word list was made with
-- ---------------------------------------------------------------------
create function public.get_vocab_list_settings(p_list_id uuid)
returns table (
  list_id           uuid,
  page_id           uuid,
  generation_id     uuid,
  language          text,
  meaning_language  text,
  level             text,
  requested_count   int,
  llm_model         text,
  prompt_version    text,
  created_at        timestamptz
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
    select vl.id, vl.page_id, g.id, g.language, g.meaning_language, g.level, g.requested_count,
           g.llm_model, g.prompt_version, vl.created_at
      from public.vocab_lists vl
      join public.llm_generations g on g.id = vl.generation_id
     where vl.id = p_list_id and vl.user_id = v_uid;
  if not found then
    raise exception 'LIST_NOT_FOUND' using hint = 'list_id does not exist or belongs to another user.';
  end if;
end;
$$;


-- ---------------------------------------------------------------------
-- Stuck analysis jobs: pending / running with no update for 15 minutes
--   -> failed, error_code JOB_TIMEOUT. The backend keeps a job alive by
--   calling update_analysis_job (running) at least every few minutes.
-- ---------------------------------------------------------------------
create function public.expire_stale_analysis_jobs(
  p_user_id  uuid default null,     -- null = all users (backend sweep)
  p_job_id   uuid default null,
  p_minutes  int  default 15
)
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_n  int;
begin
  update public.analysis_jobs j
     set status = 'failed', error_code = 'JOB_TIMEOUT',
         error_message = '분석이 중단되었어요. 다시 시도해 주세요.',
         updated_at = now(), finished_at = now()
   where j.status in ('pending', 'running')
     and j.updated_at < now() - make_interval(mins => greatest(coalesce(p_minutes, 15), 1))
     and (p_user_id is null or j.user_id = p_user_id)
     and (p_job_id is null or j.id = p_job_id);
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

-- get_analysis_job: same signature, now marks the job JOB_TIMEOUT if it is stuck
create or replace function public.get_analysis_job(p_job_id uuid)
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
volatile
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := public.require_user();
begin
  perform public.expire_stale_analysis_jobs(v_uid, p_job_id);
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
-- permissions
-- ---------------------------------------------------------------------
revoke all on function public.save_qa_log(uuid, uuid, text, text, text, jsonb) from public, anon;
revoke all on function public.get_qa_logs(uuid, int, timestamptz) from public, anon;
revoke all on function public.get_study_streak() from public, anon;
grant execute on function public.save_qa_log(uuid, uuid, text, text, text, jsonb) to authenticated;
grant execute on function public.get_qa_logs(uuid, int, timestamptz) to authenticated;
grant execute on function public.get_study_streak() to authenticated;
revoke all on function public.get_vocab_list_settings(uuid) from public, anon;
revoke all on function public.expire_stale_analysis_jobs(uuid, uuid, int) from public, anon, authenticated;
grant execute on function public.get_vocab_list_settings(uuid) to authenticated;
grant execute on function public.expire_stale_analysis_jobs(uuid, uuid, int) to service_role;   -- backend sweep only