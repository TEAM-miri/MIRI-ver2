-- =====================================================================
-- MIRI — DB test script for RPC functions (T01–T19)
-- Save as: database/tests/rpc_test.sql
--
-- How to run: paste the WHOLE file into the Supabase SQL Editor and Run.
-- It creates 2 test users, runs every check, deletes everything it
-- created, and shows a result table (ok = true means passed).
-- Runs inside a transaction and rolls back; existing fixture IDs cause failure, not deletion.
-- T13 follows the hardened user-scoped cache contract. Run only in an isolated test DB.
-- =====================================================================

begin;

-- ---------- harness ----------
drop table if exists pg_temp._t;
create temp table _t (
  test    text,
  name    text,
  ok      boolean,
  detail  text,
  at      timestamptz default clock_timestamp()
);
grant insert, select on _t to authenticated, anon;

create or replace function pg_temp.check(p_test text, p_name text, p_ok boolean, p_detail text default null)
returns void language sql as $$
  insert into _t (test, name, ok, detail) values (p_test, p_name, coalesce(p_ok, false), p_detail);
$$;

-- act as a user (what the app's JWT does)
create or replace function pg_temp.as_user(p_uid uuid) returns void language sql as $$
  select set_config('request.jwt.claims',
                    json_build_object('sub', p_uid, 'role', 'authenticated')::text, false);
$$;

-- test users (the profile row is created by the sign-up trigger)
insert into auth.users (id) values
  ('aaaaaaaa-0000-4000-8000-000000000001'),
  ('bbbbbbbb-0000-4000-8000-000000000002');

-- =====================================================================
-- User A
-- =====================================================================
select pg_temp.as_user('aaaaaaaa-0000-4000-8000-000000000001');

-- T01 same text twice -> same page, 1 row
do $$
declare r1 record; r2 record; n int;
begin
  select * into r1 from public.upsert_source_page('en', 'She r an to the statlon',
    'She ran to the station before the storm hit. It was cold.', null);
  select * into r2 from public.upsert_source_page('en', 'She r an to the statlon',
    'She ran to the station before the storm hit. It was cold.', null);
  select count(*) into n from public.source_pages where user_id = 'aaaaaaaa-0000-4000-8000-000000000001';
  perform pg_temp.check('T01', 'same text twice -> same page, 1 row',
    r1.page_id = r2.page_id and r1.is_new and not r2.is_new and n = 1,
    format('is_new %s/%s, rows %s', r1.is_new, r2.is_new, n));
  perform set_config('test.pageA', r1.page_id::text, false);
exception when others then
  perform pg_temp.check('T01', 'same text twice -> same page, 1 row', false, sqlerrm);
end $$;

-- T02 only spaces / line breaks differ -> same hash
do $$
declare r record;
begin
  select * into r from public.upsert_source_page('en', null,
    E'She ran to the station\n  before the storm hit.   It was cold.  ', null);
  perform pg_temp.check('T02', 'spaces/line breaks only -> same page',
    r.page_id::text = current_setting('test.pageA') and not r.is_new, null);
exception when others then
  perform pg_temp.check('T02', 'spaces/line breaks only -> same page', false, sqlerrm);
end $$;

-- T14 same image file -> page found before OCR
do $$
declare r record; f record;
begin
  select * into r from public.upsert_source_page('en', 'Another page.', 'Another page of the book.',
    repeat('ab', 32));
  select * into f from public.find_page_by_image(repeat('ab', 32));
  perform pg_temp.check('T14', 'same image_hash -> existing page returned (skip OCR)',
    f.page_id = r.page_id and f.confirmed_text = 'Another page of the book.', null);
exception when others then
  perform pg_temp.check('T14', 'same image_hash -> existing page returned (skip OCR)', false, sqlerrm);
end $$;

-- cache miss before anything is generated + default settings
do $$
declare c record;
begin
  select * into c from public.get_cached_generation(current_setting('test.pageA')::uuid, 'test-model', 'v1');
  perform pg_temp.check('T03a', 'no cache yet -> cache_hit false, defaults resolved',
    not c.cache_hit and c.level = 'beginner' and c.requested_count = 10 and c.meaning_language = 'ko',
    format('hit %s, level %s, count %s, meaning %s', c.cache_hit, c.level, c.requested_count, c.meaning_language));
exception when others then
  perform pg_temp.check('T03a', 'no cache yet -> cache_hit false, defaults resolved', false, sqlerrm);
end $$;

-- T05 one invalid entry -> error, nothing saved
do $$
declare ng int; nl int; failed boolean := false; msg text;
begin
  begin
    perform public.create_vocab_list(current_setting('test.pageA')::uuid, 'test-model', 'v1',
      '[{"lemma":"run","surface_form":"ran","context_meaning":"달리다","example_sentence":"She ran to the station"},
        {"lemma":"storm","surface_form":"storm","example_sentence":"before the storm hit."}]'::jsonb);
  exception when others then
    failed := true; msg := sqlerrm;
  end;
  select count(*) into ng from public.llm_generations where llm_model = 'test-model';
  select count(*) into nl from public.vocab_lists where user_id = 'aaaaaaaa-0000-4000-8000-000000000001';
  perform pg_temp.check('T05', 'invalid entry -> error, 0 rows saved (rollback)',
    failed and ng = 0 and nl = 0, format('error=%s, generations %s, lists %s', msg, ng, nl));
end $$;

-- T06 / T07 / T08 create a list: duplicate lemma removed, in_source computed, 6 of 10
do $$
declare r record; n int; n_run int; src_ok boolean; src_bad boolean;
begin
  select * into r from public.create_vocab_list(current_setting('test.pageA')::uuid, 'test-model', 'v1',
    '[{"lemma":"run","reading":null,"surface_form":"ran","context_meaning":"달려가다","example_sentence":"She ran to the station"},
      {"lemma":"Run ","surface_form":"ran","context_meaning":"달리다","example_sentence":"She ran to the station"},
      {"lemma":"station","surface_form":"station","context_meaning":"역","example_sentence":"She ran to the station before the storm hit."},
      {"lemma":"storm","surface_form":"storm","context_meaning":"폭풍","example_sentence":"before the storm hit."},
      {"lemma":"hit","surface_form":"hit","context_meaning":"(폭풍이) 닥치다","example_sentence":"the storm hit.","meaning_check":"pass"},
      {"lemma":"cold","surface_form":"cold","context_meaning":"추운","example_sentence":"It was cold."},
      {"lemma":"fly","surface_form":"flew","context_meaning":"날다","example_sentence":"Birds flew away."}]'::jsonb,
    p_title => 'Chapter 1 p.1');
  perform set_config('test.listA', r.list_id::text, false);
  perform set_config('test.genA', r.generation_id::text, false);

  select count(*) into n from public.vocab_entries where list_id = r.list_id;
  select count(*) into n_run from public.vocab_entries e join public.words w on w.id = e.word_id
   where e.list_id = r.list_id and w.lemma = 'run';
  select in_source into src_ok  from public.vocab_entries e join public.words w on w.id = e.word_id
   where e.list_id = r.list_id and w.lemma = 'cold';
  select in_source into src_bad from public.vocab_entries e join public.words w on w.id = e.word_id
   where e.list_id = r.list_id and w.lemma = 'fly';

  perform pg_temp.check('T06', 'duplicate lemma (run / Run) -> kept once', n_run = 1, format('run entries: %s', n_run));
  perform pg_temp.check('T07', 'sentence in text -> in_source true, invented -> false',
    src_ok and not src_bad, format('cold %s, fly %s', src_ok, src_bad));
  perform pg_temp.check('T08', '10 requested, 6 valid -> list saved with 6 entries',
    n = 6 and r.entry_count = 6 and not r.cache_hit, format('entries %s', n));
exception when others then
  perform pg_temp.check('T06-08', 'create list', false, sqlerrm);
end $$;

-- T03 / T04 / T16 cache lookups
do $$
declare c1 record; c2 record; c3 record;
begin
  select * into c1 from public.get_cached_generation(current_setting('test.pageA')::uuid, 'test-model', 'v1');
  select * into c2 from public.get_cached_generation(current_setting('test.pageA')::uuid, 'test-model', 'v1',
                                                     p_level => 'advanced');
  select * into c3 from public.get_cached_generation(current_setting('test.pageA')::uuid, 'test-model', 'v1',
                                                     p_meaning_language => 'en');
  perform pg_temp.check('T03', 'same text + same settings -> cached result',
    c1.cache_hit and c1.generation_id::text = current_setting('test.genA') and jsonb_array_length(c1.entries) = 6, null);
  perform pg_temp.check('T04', 'only level changed -> no cache', not c2.cache_hit, null);
  perform pg_temp.check('T16', 'only meaning_language changed -> no cache', not c3.cache_hit, null);
exception when others then
  perform pg_temp.check('T03/04/16', 'cache lookups', false, sqlerrm);
end $$;

-- T12 list view: 1 unsaved + 2 saved -> 2 shown
do $$
declare r2 record; r3 record;
begin
  perform public.save_vocab_list(current_setting('test.listA')::uuid, null);
  select * into r2 from public.create_vocab_list(current_setting('test.pageA')::uuid, 'test-model', 'v1',
    '[{"lemma":"storm","surface_form":"storm","context_meaning":"폭풍","example_sentence":"before the storm hit."}]'::jsonb,
    p_level => 'advanced');
  perform public.save_vocab_list(r2.list_id, 'Advanced list');
  select * into r3 from public.create_vocab_list(current_setting('test.pageA')::uuid, 'test-model', 'v1',
    '[{"lemma":"cold","surface_form":"cold","context_meaning":"추운","example_sentence":"It was cold."}]'::jsonb,
    p_level => 'intermediate');                      -- generated but NOT saved
exception when others then
  perform pg_temp.check('T12', 'prepare lists', false, sqlerrm);
end $$;

set role authenticated;
do $$
declare n int; titles text;
begin
  select count(*), string_agg(title, ', ') into n, titles
    from public.vocab_lists where saved_at is not null;
  perform pg_temp.check('T12', '1 unsaved + 2 saved -> my lists shows 2', n = 2, titles);
exception when others then
  perform pg_temp.check('T12', '1 unsaved + 2 saved -> my lists shows 2', false, sqlerrm);
end $$;
reset role;

-- =====================================================================
-- User B
-- =====================================================================
select pg_temp.as_user('bbbbbbbb-0000-4000-8000-000000000002');

-- T13 another user, same text + settings -> separate untrusted cache
do $$
declare p record; c record; r record; n int;
begin
  select * into p from public.upsert_source_page('en', null,
    'She ran to the station before the storm hit. It was cold.', null);
  select * into c from public.get_cached_generation(p.page_id, 'test-model', 'v1');
  select * into r from public.create_vocab_list(p.page_id, 'test-model', 'v1',
    '[{"lemma":"run","surface_form":"ran","context_meaning":"달리다","example_sentence":"She ran to the station"}]'::jsonb);
  select count(*) into n from public.llm_generations where llm_model = 'test-model' and level = 'beginner';
  perform pg_temp.check('T13', 'user B, same text -> separate generation',
    p.is_new and not c.cache_hit and not r.cache_hit and r.generation_id::text <> current_setting('test.genA')
      and r.entry_count = 1 and n = 2,
    format('B page new %s, hit %s/%s, generations %s', p.is_new, c.cache_hit, r.cache_hit, n));
exception when others then
  perform pg_temp.check('T13', 'user B has isolated cache', false, sqlerrm);
end $$;

-- T10 B uses A's page_id -> rejected
do $$
begin
  perform public.create_vocab_list(current_setting('test.pageA')::uuid, 'test-model', 'v9',
    '[{"lemma":"x","surface_form":"x","context_meaning":"x","example_sentence":"x"}]'::jsonb);
  perform pg_temp.check('T10', 'B calls create_vocab_list with A''s page -> rejected', false, 'was accepted!');
exception when others then
  perform pg_temp.check('T10', 'B calls create_vocab_list with A''s page -> rejected',
    sqlerrm = 'PAGE_NOT_FOUND', sqlerrm);
end $$;

set role authenticated;

-- T09 B reads A's list -> 0 rows (RLS)
do $$
declare n int; m int;
begin
  select count(*) into n from public.vocab_lists where id = current_setting('test.listA')::uuid;
  select count(*) into m from public.vocab_entries where list_id = current_setting('test.listA')::uuid;
  perform pg_temp.check('T09', 'B reads A''s list and entries -> 0 rows', n = 0 and m = 0, format('%s / %s', n, m));
exception when others then
  perform pg_temp.check('T09', 'B reads A''s list -> 0 rows', false, sqlerrm);
end $$;

-- T15 users cannot read the shared cache table directly
do $$
declare n int;
begin
  select count(*) into n from public.llm_generations;
  perform pg_temp.check('T15', 'user reads llm_generations directly -> denied', false, format('read %s rows!', n));
exception when insufficient_privilege then
  perform pg_temp.check('T15', 'user reads llm_generations directly -> denied', true, sqlerrm);
when others then
  perform pg_temp.check('T15', 'user reads llm_generations directly -> denied', false, sqlerrm);
end $$;

-- T19a direct insert into a table -> denied (writes only via RPC)
do $$
begin
  insert into public.source_pages (user_id, language, ocr_text, confirmed_text, content_hash)
  values ('bbbbbbbb-0000-4000-8000-000000000002', 'en', 'x', 'x', repeat('0', 64));
  perform pg_temp.check('T19a', 'direct insert into a table -> denied', false, 'insert succeeded!');
exception when insufficient_privilege then
  perform pg_temp.check('T19a', 'direct insert into a table -> denied', true, sqlerrm);
when others then
  perform pg_temp.check('T19a', 'direct insert into a table -> denied', false, sqlerrm);
end $$;
reset role;

-- =====================================================================
-- Back to user A
-- =====================================================================
select pg_temp.as_user('aaaaaaaa-0000-4000-8000-000000000001');

-- T11 delete a list -> entries gone, words + shared cache kept
set role authenticated;
do $$
declare n_list int; n_ent int; n_words int; n_gen int;
begin
  delete from public.vocab_lists where id = current_setting('test.listA')::uuid;
  select count(*) into n_list from public.vocab_lists where id = current_setting('test.listA')::uuid;
  select count(*) into n_ent from public.vocab_entries where list_id = current_setting('test.listA')::uuid;
  select count(*) into n_words from public.words where lemma in ('run','station','storm','hit','cold','fly');
  perform set_config('test.n_words', n_words::text, false);
  perform pg_temp.check('T11', 'delete list -> list and entries removed, words kept',
    n_list = 0 and n_ent = 0 and n_words = 6, format('lists %s, entries %s, words %s', n_list, n_ent, n_words));
exception when others then
  perform pg_temp.check('T11', 'delete list', false, sqlerrm);
end $$;
reset role;

do $$
declare n_gen int;
begin
  select count(*) into n_gen from public.llm_generations where id = current_setting('test.genA')::uuid;
  perform pg_temp.check('T11b', 'delete list -> shared cached result kept', n_gen = 1, null);
end $$;

-- T17 Japanese: line breaks don't change the hash; sentence split by a line break is still in_source
do $$
declare p1 record; p2 record; r record; src boolean;
begin
  select * into p1 from public.upsert_source_page('ja', null, E'彼は朝ご飯を\n食べた。それから学校へ行った。', null);
  select * into p2 from public.upsert_source_page('ja', null, E'彼は朝ご飯を食べた。\nそれから学校へ\n行った。', null);
  perform pg_temp.check('T17a', 'Japanese: only line breaks differ -> same page', p1.page_id = p2.page_id, null);

  select * into r from public.create_vocab_list(p1.page_id, 'test-model', 'v1',
    '[{"lemma":"食べる","reading":"たべる","surface_form":"食べた","context_meaning":"먹다","example_sentence":"彼は朝ご飯を食べた。"},
      {"lemma":"学校","reading":"がっこう","surface_form":"学校","context_meaning":"학교","example_sentence":"それから学校へ行った。"},
      {"lemma":"生","reading":"なま","surface_form":"生","context_meaning":"날것","example_sentence":"生の魚。"},
      {"lemma":"生","reading":"せい","surface_form":"生","context_meaning":"삶","example_sentence":"生と死。"}]'::jsonb);
  select e.in_source into src from public.vocab_entries e join public.words w on w.id = e.word_id
   where e.list_id = r.list_id and w.lemma = '食べる';
  perform pg_temp.check('T17b', 'Japanese: sentence split by a line break -> in_source true', src, null);
  perform set_config('test.listJa', r.list_id::text, false);
exception when others then
  perform pg_temp.check('T17', 'Japanese text', false, sqlerrm);
end $$;

-- T18 same lemma, different reading -> 2 words; unsupported language -> rejected
do $$
declare n int; ok_zh boolean := false; msg text;
begin
  select count(*) into n from public.words where language = 'ja' and lemma = '生';
  begin
    perform public.upsert_source_page('zh', null, '我们去学校。', null);
  exception when others then
    ok_zh := (sqlerrm = 'INVALID_PAGE'); msg := sqlerrm;
  end;
  perform pg_temp.check('T18a', 'Japanese: 生 (なま) and 生 (せい) -> 2 separate words', n = 2, format('%s rows', n));
  perform pg_temp.check('T18b', 'unsupported language zh -> rejected', ok_zh, msg);
exception when others then
  perform pg_temp.check('T18', 'languages', false, sqlerrm);
end $$;

-- T19b not signed in -> rejected;  T19c anon role cannot call RPCs
do $$
begin
  perform set_config('request.jwt.claims', '', false);
  perform public.find_page_by_image(repeat('ab', 32));
  perform pg_temp.check('T19b', 'no signed-in user -> NOT_AUTHENTICATED', false, 'call succeeded!');
exception when others then
  perform pg_temp.check('T19b', 'no signed-in user -> NOT_AUTHENTICATED', sqlerrm = 'NOT_AUTHENTICATED', sqlerrm);
end $$;

set role anon;
do $$
begin
  perform public.find_page_by_image(repeat('ab', 32));
  perform pg_temp.check('T19c', 'anon key (not signed in) cannot call RPCs', false, 'call succeeded!');
exception when insufficient_privilege then
  perform pg_temp.check('T19c', 'anon key (not signed in) cannot call RPCs', true, sqlerrm);
when others then
  perform pg_temp.check('T19c', 'anon key (not signed in) cannot call RPCs', false, sqlerrm);
end $$;
reset role;

-- save: rename + keeps the first saved time; wrong list -> LIST_NOT_FOUND
select pg_temp.as_user('aaaaaaaa-0000-4000-8000-000000000001');
do $$
declare s1 record; s2 record; bad boolean := false;
begin
  select * into s1 from public.save_vocab_list(current_setting('test.listJa')::uuid, '日本語 p.1');
  select * into s2 from public.save_vocab_list(current_setting('test.listJa')::uuid, null);
  begin
    perform public.save_vocab_list(gen_random_uuid(), null);
  exception when others then bad := (sqlerrm = 'LIST_NOT_FOUND');
  end;
  perform pg_temp.check('T20', 'save: title set, saved_at kept on re-save, unknown list -> LIST_NOT_FOUND',
    s1.title = '日本語 p.1' and s2.title = '日本語 p.1' and s1.saved_at = s2.saved_at and bad, null);
exception when others then
  perform pg_temp.check('T20', 'save list', false, sqlerrm);
end $$;

-- ---------- clean up and show results ----------
select set_config('request.jwt.claims', '', false);


select test, ok, name, detail
from _t
order by at;

rollback;