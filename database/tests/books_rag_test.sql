-- =====================================================================
-- MIRI — DB test: books, page versions, RAG search (BR01–BR19 + BR13b)
-- Save as: database/tests/books_rag_test.sql
--
-- How to run: paste the WHOLE file into the Supabase SQL Editor and Run.
-- Runs inside one transaction and rolls back: no test data is left behind.
-- Uses tiny 3-dimension vectors so the expected order is easy to see
-- (BR09 also checks a real 1024-dimension vector).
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
  ('aaaaaaaa-0000-4000-8000-0000000000d1'),
  ('bbbbbbbb-0000-4000-8000-0000000000d2');

-- ---------------------------------------------------------------- user A
select pg_temp.as_user('aaaaaaaa-0000-4000-8000-0000000000d1');

-- BR01 create two books; bad title / language rejected
do $$
declare b1 uuid; b2 uuid; e1 text; e2 text;
begin
  b1 := public.create_book('  Test Book One  ', 'en');
  b2 := public.create_book('Test Book Two');
  perform set_config('test.book1', b1::text, false);
  perform set_config('test.book2', b2::text, false);
  begin perform public.create_book('   '); exception when others then e1 := sqlerrm; end;
  begin perform public.create_book('Bad language', 'fr'); exception when others then e2 := sqlerrm; end;
  perform pg_temp.check('BR01', 'create books; empty title / bad language -> INVALID_BOOK',
    b1 is not null and b2 is not null
    and (select title from public.books where id = b1) = 'Test Book One'
    and e1 = 'INVALID_BOOK' and e2 = 'INVALID_BOOK',
    format('%s / %s', e1, e2));
exception when others then
  perform pg_temp.check('BR01', 'create books', false, sqlerrm);
end $$;

-- BR02 register page 1 of book 1 -> version 1, new
do $$
declare r record;
begin
  select * into r from public.register_book_page(current_setting('test.book1')::uuid, 1, 'en', null,
    E'The fox ran into the forest.\n\nThe river was cold in winter.');
  perform set_config('test.p1v1', r.page_id::text, false);
  perform pg_temp.check('BR02', 'register page 1 -> version 1, is_new',
    r.version = 1 and r.is_new, format('version %s, new %s', r.version, r.is_new));
exception when others then
  perform pg_temp.check('BR02', 'register page', false, sqlerrm);
end $$;

-- BR03 same text again (only spaces / line breaks differ) -> same row, not new
do $$
declare r record; n int;
begin
  select * into r from public.register_book_page(current_setting('test.book1')::uuid, 1, 'en', null,
    E'The fox ran into the forest. The river was cold in winter.');
  select count(*) into n from public.source_pages where book_id = current_setting('test.book1')::uuid;
  perform pg_temp.check('BR03', 'same text again -> same page, no new version',
    not r.is_new and r.page_id = current_setting('test.p1v1')::uuid and r.version = 1 and n = 1,
    format('version %s, new %s, rows %s', r.version, r.is_new, n));
exception when others then
  perform pg_temp.check('BR03', 'same text again', false, sqlerrm);
end $$;

-- BR04 edited text -> version 2, linked to version 1; version 1 is kept
do $$
declare r record; v_prev uuid; n int;
begin
  select * into r from public.register_book_page(current_setting('test.book1')::uuid, 1, 'en', null,
    E'The fox ran into the dark forest.\n\nThe river was cold in winter.');
  perform set_config('test.p1v2', r.page_id::text, false);
  select prev_page_id into v_prev from public.source_pages where id = r.page_id;
  select count(*) into n from public.source_pages where book_id = current_setting('test.book1')::uuid and page_number = 1;
  perform pg_temp.check('BR04', 'edited text -> version 2 linked to version 1',
    r.is_new and r.version = 2 and v_prev = current_setting('test.p1v1')::uuid and n = 2,
    format('version %s, prev ok %s, rows %s', r.version, v_prev = current_setting('test.p1v1')::uuid, n));
exception when others then
  perform pg_temp.check('BR04', 'edit -> new version', false, sqlerrm);
end $$;

-- BR05 same text allowed in another book AND as a page without a book (v1)
do $$
declare r record; v1 record;
begin
  select * into r from public.register_book_page(current_setting('test.book2')::uuid, 7, 'en', null,
    E'The fox ran into the dark forest.\n\nThe river was cold in winter.');
  perform set_config('test.b2p7', r.page_id::text, false);
  select * into v1 from public.upsert_source_page('en', null,
    E'The fox ran into the dark forest.\n\nThe river was cold in winter.', null);
  perform set_config('test.nobook', v1.page_id::text, false);
  perform pg_temp.check('BR05', 'same text in book 2 and without a book -> separate pages',
    r.is_new and v1.is_new and r.page_id <> current_setting('test.p1v2')::uuid and v1.page_id <> r.page_id,
    format('book2 new %s, no-book new %s', r.is_new, v1.is_new));
exception when others then
  perform pg_temp.check('BR05', 'same text other book', false, sqlerrm);
end $$;

-- BR06 v1 behavior kept: pages without a book still dedupe on the same text
do $$
declare v1 record;
begin
  select * into v1 from public.upsert_source_page('en', null,
    E'The fox ran into the dark forest.  The river was cold in winter.', null);
  perform pg_temp.check('BR06', 'v1 upsert_source_page still returns the existing page',
    not v1.is_new and v1.page_id = current_setting('test.nobook')::uuid, format('new %s', v1.is_new));
exception when others then
  perform pg_temp.check('BR06', 'v1 dedupe', false, sqlerrm);
end $$;

-- BR07 bad page input rejected
do $$
declare e1 text; e2 text; e3 text; e4 text;
begin
  begin perform public.register_book_page(current_setting('test.book1')::uuid, 2, 'ja', null, 'Japanese label but English book.');
  exception when others then e1 := sqlerrm; end;
  begin perform public.register_book_page(current_setting('test.book1')::uuid, 0, 'en', null, 'Page zero.');
  exception when others then e2 := sqlerrm; end;
  begin perform public.register_book_page(current_setting('test.book1')::uuid, 2, 'en', null, E' \n ');
  exception when others then e3 := sqlerrm; end;
  begin perform public.register_book_page(gen_random_uuid(), 1, 'en', null, 'No such book.');
  exception when others then e4 := sqlerrm; end;
  perform pg_temp.check('BR07', 'language mismatch / page 0 / empty text / unknown book -> rejected',
    e1 = 'LANGUAGE_MISMATCH' and e2 = 'INVALID_PAGE' and e3 = 'EMPTY_TEXT' and e4 = 'BOOK_NOT_FOUND',
    format('%s / %s / %s / %s', e1, e2, e3, e4));
end $$;

-- BR08 only the latest version of a book page can be indexed
do $$
declare e1 text; e2 text;
begin
  begin perform public.save_page_chunks(current_setting('test.p1v1')::uuid, 'test-embed',
          '[{"chunk_index":0,"content":"old","embedding":[1,0,0]}]'::jsonb);
  exception when others then e1 := sqlerrm; end;
  begin perform public.save_page_chunks(current_setting('test.nobook')::uuid, 'test-embed',
          '[{"chunk_index":0,"content":"no book","embedding":[1,0,0]}]'::jsonb);
  exception when others then e2 := sqlerrm; end;
  perform pg_temp.check('BR08', 'old version -> OUTDATED_VERSION; page without book -> PAGE_NOT_IN_BOOK',
    e1 = 'OUTDATED_VERSION' and e2 = 'PAGE_NOT_IN_BOOK', format('%s / %s', e1, e2));
end $$;

-- BR09 save paragraphs (3 dims) for book 1 and book 2; a real 1024-dim vector is accepted too
do $$
declare s1 record; s2 record; s3 record; v_big text;
begin
  select * into s1 from public.save_page_chunks(current_setting('test.p1v2')::uuid, 'test-embed', '[
    {"chunk_index":0, "content":"The fox ran into the dark forest.", "embedding":[1, 0, 0]},
    {"chunk_index":1, "content":"The river was cold in winter.",     "embedding":[0, 1, 0]}
  ]'::jsonb);
  select * into s2 from public.save_page_chunks(current_setting('test.b2p7')::uuid, 'test-embed', '[
    {"chunk_index":0, "content":"The fox ran into the dark forest.", "embedding":[1, 0, 0]}
  ]'::jsonb);
  select '[' || string_agg(case when i = 1 then '1' else '0' end, ',') || ']' into v_big from generate_series(1, 1024) i;
  select * into s3 from public.save_page_chunks(current_setting('test.p1v2')::uuid, 'qwen3-embedding:0.6b',
    jsonb_build_array(jsonb_build_object('chunk_index', 0, 'content', 'The fox ran into the dark forest.', 'embedding', v_big::jsonb)));
  perform pg_temp.check('BR09', 'save paragraphs: book1 2 rows, book2 1 row, 1024-dim row',
    s1.is_new and s1.saved_count = 2 and s2.saved_count = 1 and s3.dims = 1024,
    format('book1 %s, book2 %s, qwen dims %s', s1.saved_count, s2.saved_count, s3.dims));
exception when others then
  perform pg_temp.check('BR09', 'save paragraphs', false, sqlerrm);
end $$;

-- BR10 duplicate save kept; bad chunks rejected
do $$
declare s record; e1 text; e2 text; e3 text;
begin
  select * into s from public.save_page_chunks(current_setting('test.p1v2')::uuid, 'test-embed',
    '[{"chunk_index":0,"content":"different","embedding":[0.5,0.5,0]}]'::jsonb);
  begin perform public.save_page_chunks(current_setting('test.b2p7')::uuid, 'x-embed', '[]'::jsonb);
  exception when others then e1 := sqlerrm; end;
  begin perform public.save_page_chunks(current_setting('test.b2p7')::uuid, 'x-embed',
          '[{"chunk_index":0,"content":"a","embedding":[1,0]},{"chunk_index":1,"content":"b","embedding":[1,0,0]}]'::jsonb);
  exception when others then e2 := sqlerrm; end;
  begin perform public.save_page_chunks(current_setting('test.b2p7')::uuid, 'x-embed',
          '[{"chunk_index":0,"content":"a","embedding":["x"]}]'::jsonb);
  exception when others then e3 := sqlerrm; end;
  perform pg_temp.check('BR10', 'duplicate kept; empty / mixed dims / non-numbers rejected',
    not s.is_new and s.saved_count = 2 and e1 = 'INVALID_CHUNKS' and e2 = 'INVALID_EMBEDDING' and e3 = 'INVALID_EMBEDDING',
    format('dup new %s / %s / %s / %s', s.is_new, e1, e2, e3));
exception when others then
  perform pg_temp.check('BR10', 'duplicate / bad chunks', false, sqlerrm);
end $$;

-- BR11 search stays inside the selected book, most similar first, with page number
do $$
declare r record; n1 int; n2 int;
begin
  select * into r from public.match_book_paragraphs(current_setting('test.book1')::uuid, '[0.9, 0.1, 0]', 5, 'test-embed') limit 1;
  select count(*) into n1 from public.match_book_paragraphs(current_setting('test.book1')::uuid, '[1, 0, 0]', 20, 'test-embed');
  select count(*) into n2 from public.match_book_paragraphs(current_setting('test.book2')::uuid, '[1, 0, 0]', 20, 'test-embed');
  perform pg_temp.check('BR11', 'book1 search -> 2 rows (fox first, page 1 v2); book2 -> 1 row',
    r.paragraph_id is not null and r.chunk_index = 0 and r.page_number = 1 and r.version = 2 and r.similarity > 0.9 and n1 = 2 and n2 = 1,
    format('first %s p%s v%s sim %s; book1 %s rows, book2 %s rows',
      r.chunk_index, r.page_number, r.version, round(r.similarity::numeric, 3), n1, n2));
exception when others then
  perform pg_temp.check('BR11', 'search in book', false, sqlerrm);
end $$;

-- BR12 other model / other dimension never mixed
do $$
declare n_q int; n_dim int; n_def int;
begin
  select count(*) into n_q from public.match_book_paragraphs(current_setting('test.book1')::uuid, (select '[' || string_agg(case when i = 1 then '1' else '0' end, ',') || ']' from generate_series(1, 1024) i)::extensions.vector, 20, 'qwen3-embedding:0.6b');
  select count(*) into n_dim from public.match_book_paragraphs(current_setting('test.book1')::uuid, '[1, 0]', 20, 'test-embed');
  select count(*) into n_def from public.match_book_paragraphs(current_setting('test.book1')::uuid,
    (select '[' || string_agg(case when i = 1 then '1' else '0' end, ',') || ']' from generate_series(1, 1024) i)::extensions.vector);
  perform pg_temp.check('BR12', 'qwen model -> only its 1 row; wrong dimension -> 0 rows; defaults (3, qwen) work',
    n_q = 1 and n_dim = 0 and n_def = 1, format('qwen %s rows, 2-dim %s rows, defaults %s rows', n_q, n_dim, n_def));
exception when others then
  perform pg_temp.check('BR12', 'models apart', false, sqlerrm);
end $$;

-- BR13 editing the page again (version 3) -> version 2 paragraphs drop out of search
do $$
declare r record; n int; e text;
begin
  select * into r from public.register_book_page(current_setting('test.book1')::uuid, 1, 'en', null,
    E'A fox ran into the dark forest.\n\nThe river was very cold in winter.');
  perform set_config('test.p1v3', r.page_id::text, false);
  select count(*) into n from public.match_book_paragraphs(current_setting('test.book1')::uuid, '[1, 0, 0]', 20, 'test-embed');
  begin perform public.save_page_chunks(current_setting('test.p1v2')::uuid, 'other-embed',
          '[{"chunk_index":0,"content":"late","embedding":[1,0,0]}]'::jsonb);
  exception when others then e := sqlerrm; end;
  perform pg_temp.check('BR13', 'version 3 -> old paragraphs not searched; v2 can no longer be indexed',
    r.version = 3 and n = 0 and e = 'OUTDATED_VERSION', format('version %s, rows %s, %s', r.version, n, e));
exception when others then
  perform pg_temp.check('BR13', 'latest version only', false, sqlerrm);
end $$;

-- BR13b page list: latest version only + index status
do $$
declare r1 record; r2 record; n int;
begin
  select count(*) into n from public.get_book_pages(current_setting('test.book1')::uuid, 'test-embed');
  select * into r1 from public.get_book_pages(current_setting('test.book1')::uuid, 'test-embed');
  select * into r2 from public.get_book_pages(current_setting('test.book2')::uuid, 'test-embed');
  perform pg_temp.check('BR13b', 'get_book_pages: book1 -> 1 row (v3, not indexed); book2 -> indexed',
    n = 1 and r1.version = 3 and r1.page_id = current_setting('test.p1v3')::uuid and not r1.indexed
    and r2.page_number = 7 and r2.indexed and r2.paragraph_count = 1,
    format('book1 rows %s v%s indexed %s; book2 p%s indexed %s', n, r1.version, r1.indexed, r2.page_number, r2.indexed));
exception when others then
  perform pg_temp.check('BR13b', 'get_book_pages', false, sqlerrm);
end $$;

-- BR14 give the latest page a word list + summary (for the delete test)
do $$
declare g uuid; s record;
begin
  insert into public.llm_generations (user_id, content_hash, language, meaning_language, level, requested_count, llm_model, prompt_version, entries)
  select sp.user_id, sp.content_hash, 'en', 'ko', 'beginner', 1, 'test-model', 'test-v1', '[]'::jsonb
    from public.source_pages sp where sp.id = current_setting('test.p1v3')::uuid
  returning id into g;
  insert into public.vocab_lists (user_id, page_id, generation_id, title, saved_at)
  values ('aaaaaaaa-0000-4000-8000-0000000000d1', current_setting('test.p1v3')::uuid, g, 'Test list', now());
  select * into s from public.save_text_result(current_setting('test.p1v3')::uuid, 'summarize', 'test-model', 'text-v1', 'ok',
    p_summary => 'A fox ran into a forest in winter.');
  perform pg_temp.check('BR14', 'word list + summary saved on version 3', s.is_new, null);
exception when others then
  perform pg_temp.check('BR14', 'setup list + summary', false, sqlerrm);
end $$;

-- ---------------------------------------------------------------- user B
select pg_temp.as_user('bbbbbbbb-0000-4000-8000-0000000000d2');

-- BR15 B cannot use A's book or page through the functions
do $$
declare e1 text; e2 text; e3 text; e4 text;
begin
  begin perform public.register_book_page(current_setting('test.book1')::uuid, 9, 'en', null, 'B writes into A''s book.');
  exception when others then e1 := sqlerrm; end;
  begin perform public.match_book_paragraphs(current_setting('test.book1')::uuid, '[1,0,0]', 5, 'test-embed');
  exception when others then e2 := sqlerrm; end;
  begin perform public.save_page_chunks(current_setting('test.p1v3')::uuid, 'test-embed',
          '[{"chunk_index":0,"content":"x","embedding":[1,0,0]}]'::jsonb);
  exception when others then e3 := sqlerrm; end;
  begin perform public.get_book_pages(current_setting('test.book1')::uuid);
  exception when others then e4 := sqlerrm; end;
  perform pg_temp.check('BR15', 'B: register / search / save / list on A''s data -> rejected',
    e1 = 'BOOK_NOT_FOUND' and e2 = 'BOOK_NOT_FOUND' and e3 = 'PAGE_NOT_FOUND' and e4 = 'BOOK_NOT_FOUND',
    format('%s / %s / %s / %s', e1, e2, e3, e4));
end $$;

set role authenticated;

-- BR16 B sees nothing, cannot rename or insert directly
do $$
declare n_b int; n_c int; n_upd int; e1 text; e2 text;
begin
  select count(*) into n_b from public.books;
  select count(*) into n_c from public.page_chunks;
  update public.books set title = 'hacked' where id = current_setting('test.book1')::uuid;
  get diagnostics n_upd = row_count;
  begin insert into public.books (user_id, title) values ('bbbbbbbb-0000-4000-8000-0000000000d2', 'direct');
  exception when insufficient_privilege then e1 := 'denied'; when others then e1 := sqlerrm; end;
  begin insert into public.page_chunks (user_id, page_id, chunk_index, content, embedding, embed_model)
        values ('bbbbbbbb-0000-4000-8000-0000000000d2', current_setting('test.p1v3')::uuid, 9, 'x', '[1,0,0]', 'test-embed');
  exception when insufficient_privilege then e2 := 'denied'; when others then e2 := sqlerrm; end;
  perform pg_temp.check('BR16', 'B: 0 books, 0 paragraphs, rename 0 rows, direct inserts denied',
    n_b = 0 and n_c = 0 and n_upd = 0 and e1 = 'denied' and e2 = 'denied',
    format('books %s, chunks %s, renamed %s, %s / %s', n_b, n_c, n_upd, e1, e2));
exception when others then
  perform pg_temp.check('BR16', 'B direct access', false, sqlerrm);
end $$;
reset role;

-- ---------------------------------------------------------------- user A again
select pg_temp.as_user('aaaaaaaa-0000-4000-8000-0000000000d1');
set role authenticated;

-- BR17 A can rename, but cannot move the book to another user
do $$
declare e text;
begin
  update public.books set title = 'Renamed Book' where id = current_setting('test.book1')::uuid;
  begin update public.books set user_id = 'bbbbbbbb-0000-4000-8000-0000000000d2' where id = current_setting('test.book1')::uuid;
  exception when insufficient_privilege then e := 'denied'; when others then e := sqlerrm; end;
  perform pg_temp.check('BR17', 'rename ok; changing owner denied',
    (select title from public.books where id = current_setting('test.book1')::uuid) = 'Renamed Book' and e = 'denied', e);
exception when others then
  perform pg_temp.check('BR17', 'rename', false, sqlerrm);
end $$;

-- BR18 delete book 1 -> its pages (all versions), paragraphs, word lists, summaries gone; book 2 untouched
do $$
declare n_p int; n_c int; n_l int; n_s int; n_b2 int;
begin
  delete from public.books where id = current_setting('test.book1')::uuid;
  select count(*) into n_p from public.source_pages where id in (current_setting('test.p1v1')::uuid,
    current_setting('test.p1v2')::uuid, current_setting('test.p1v3')::uuid);
  select count(*) into n_c from public.page_chunks where page_id in (current_setting('test.p1v2')::uuid, current_setting('test.p1v3')::uuid);
  select count(*) into n_l from public.vocab_lists where page_id = current_setting('test.p1v3')::uuid;
  select count(*) into n_s from public.page_text_results where page_id = current_setting('test.p1v3')::uuid;
  select count(*) into n_b2 from public.page_chunks where page_id = current_setting('test.b2p7')::uuid;
  perform pg_temp.check('BR18', 'delete book -> pages / paragraphs / lists / summaries gone; other book kept',
    n_p = 0 and n_c = 0 and n_l = 0 and n_s = 0 and n_b2 = 1,
    format('pages %s, chunks %s, lists %s, summaries %s, book2 chunks %s', n_p, n_c, n_l, n_s, n_b2));
exception when others then
  perform pg_temp.check('BR18', 'delete book cascade', false, sqlerrm);
end $$;
reset role;

-- BR19 anon (not signed in) cannot call
set role anon;
do $$
declare e1 text; e2 text;
begin
  begin perform public.create_book('anon book'); exception when insufficient_privilege then e1 := 'denied'; when others then e1 := sqlerrm; end;
  begin perform public.match_book_paragraphs(gen_random_uuid(), '[1,0,0]', 5, 'test-embed');
  exception when insufficient_privilege then e2 := 'denied'; when others then e2 := sqlerrm; end;
  perform pg_temp.check('BR19', 'anon key cannot create books or search', e1 = 'denied' and e2 = 'denied', format('%s / %s', e1, e2));
end $$;
reset role;

select set_config('request.jwt.claims', '', false);

select test, ok, name, detail from _t order by at;

rollback;