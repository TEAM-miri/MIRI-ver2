-- =====================================================================
-- MIRI v2 — books, page versions, RAG paragraphs (pgvector)
-- Save as: database/supabase/migrations/<timestamp>_books_rag.sql
-- Requirements: DB-02 (books/pages/versions), DB-03 (paragraphs/vectors),
--               DB-07 (book delete cascade), AI-04 / FE-04 (search one book)
--
-- Team decisions (2026-11-20):
--  1. Editing a page's text creates a NEW VERSION ROW linked to the previous
--     one. Search, word lists and summaries use only the latest version.
--  2. RAG searches ONE book the user selects.
--  3. Embedding model: Qwen3-Embedding-0.6B (1024 dims). The vector column is
--     not fixed to 1024 so a later model change needs no migration.
--  4. Deleting a book deletes its pages, paragraphs, word lists, summaries
--     (and Q&A, added later). Word history cleanup comes with the quiz tables.
--
-- v1 compatibility: pages without a book keep working exactly as before
-- (upsert_source_page, same-text dedupe). db_contract_version stays 2.
-- =====================================================================

create extension if not exists vector with schema extensions;

-- ---------------------------------------------------------------------
-- 1. books
-- ---------------------------------------------------------------------
create table public.books (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles (id) on delete cascade,
  title       text not null,
  language    text,                                   -- book language (en / ko / ja), optional
  created_at  timestamptz not null default now(),

  constraint books_title_check    check (length(btrim(title)) between 1 and 200),
  constraint books_language_check check (language is null or language in ('en', 'ko', 'ja')),
  constraint books_id_user_key    unique (id, user_id)   -- target for ownership FKs
);

create index books_user_idx on public.books (user_id, created_at desc);

alter table public.books enable row level security;

create policy books_select_own on public.books
  for select to authenticated using (user_id = (select auth.uid()));
create policy books_update_own on public.books
  for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy books_delete_own on public.books
  for delete to authenticated using (user_id = (select auth.uid()));

revoke all on public.books from public, anon, authenticated;
grant select, delete on public.books to authenticated;
grant update (title) on public.books to authenticated;      -- rename only


-- ---------------------------------------------------------------------
-- 2. source_pages: book, page number, version
--    v1 pages: book_id / page_number NULL, version 1 (unchanged behavior)
-- ---------------------------------------------------------------------
alter table public.source_pages
  add column book_id      uuid,
  add column page_number  int,
  add column version      int not null default 1,
  add column prev_page_id uuid references public.source_pages (id) on delete set null;

alter table public.source_pages
  add constraint source_pages_book_owner_fkey
    foreign key (book_id, user_id) references public.books (id, user_id) on delete cascade,
  add constraint source_pages_book_page_check
    check ((book_id is null) = (page_number is null)),
  add constraint source_pages_page_number_check
    check (page_number is null or page_number between 1 and 100000),
  add constraint source_pages_version_check
    check (version >= 1);

-- one row per (book, page number, version)
create unique index source_pages_book_page_version_key
  on public.source_pages (book_id, page_number, version)
  where book_id is not null;

-- v1 rule "same user + same text = one page" now applies only to pages without a book
alter table public.source_pages drop constraint source_pages_user_hash_key;
create unique index source_pages_user_hash_nobook_key
  on public.source_pages (user_id, content_hash)
  where book_id is null;

create index source_pages_prev_idx on public.source_pages (prev_page_id);


-- v1 function, same signature and behavior, rewritten for the new index
create or replace function public.upsert_source_page(
  p_language        text,
  p_ocr_text        text,
  p_confirmed_text  text,
  p_image_hash      text default null
)
returns table (
  page_id       uuid,
  content_hash  text,
  is_new        boolean
)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_uid   uuid := public.require_user();
  v_hash  text;
  v_img   text := nullif(lower(btrim(p_image_hash)), '');
  v_id    uuid;
begin
  if p_language is null or p_language not in ('en','ko','ja')
     or length(p_confirmed_text) > 15000 or length(p_ocr_text) > 15000 then
    raise exception 'INVALID_PAGE';
  end if;
  if p_confirmed_text is null or public.normalize_text(p_confirmed_text) = '' then
    raise exception 'EMPTY_TEXT' using hint = 'confirmed_text is empty; ask the user to re-scan.';
  end if;

  v_hash := public.text_hash(p_confirmed_text);

  insert into public.source_pages (user_id, language, image_hash, ocr_text, confirmed_text, content_hash)
  values (v_uid, p_language, v_img, coalesce(p_ocr_text, p_confirmed_text), p_confirmed_text, v_hash)
  on conflict (user_id, content_hash) where book_id is null do nothing
  returning id into v_id;

  if v_id is not null then
    return query select v_id, v_hash, true;
    return;
  end if;

  if exists (select 1 from public.source_pages sp where sp.user_id = v_uid and sp.book_id is null
      and sp.content_hash = v_hash and sp.language <> p_language) then
    raise exception 'LANGUAGE_MISMATCH';
  end if;

  update public.source_pages sp
     set image_hash = coalesce(sp.image_hash, v_img)
   where sp.user_id = v_uid and sp.book_id is null and sp.content_hash = v_hash
  returning sp.id into v_id;

  return query select v_id, v_hash, false;
end;
$$;


-- ---------------------------------------------------------------------
-- 3. page_chunks: RAG paragraphs + embeddings (per user)
-- ---------------------------------------------------------------------
create table public.page_chunks (
  id           bigint generated always as identity primary key,
  user_id      uuid not null references public.profiles (id) on delete cascade,
  page_id      uuid not null,
  chunk_index  int  not null,                    -- paragraph order in the page (0, 1, 2 ...)
  content      text not null,                    -- paragraph text, cut from confirmed_text
  embedding    extensions.vector not null,       -- 1024 dims for Qwen3-Embedding-0.6B; not fixed on purpose
  embed_model  text not null,                    -- e.g. qwen3-embedding:0.6b
  created_at   timestamptz not null default now(),

  constraint page_chunks_page_owner_fkey
    foreign key (page_id, user_id) references public.source_pages (id, user_id) on delete cascade,
  constraint page_chunks_key unique (page_id, embed_model, chunk_index),
  constraint page_chunks_index_check   check (chunk_index >= 0),
  constraint page_chunks_content_check check (length(btrim(content)) between 1 and 4000),
  constraint page_chunks_model_check   check (length(btrim(embed_model)) between 1 and 200),
  constraint page_chunks_dims_check    check (extensions.vector_dims(embedding) between 1 and 4096)
);

create index page_chunks_user_model_idx on public.page_chunks (user_id, embed_model);
create index page_chunks_page_user_idx  on public.page_chunks (page_id, user_id);

alter table public.page_chunks enable row level security;

create policy page_chunks_select_own on public.page_chunks
  for select to authenticated using (user_id = (select auth.uid()));

revoke all on public.page_chunks from public, anon, authenticated;
grant select on public.page_chunks to authenticated;


-- ---------------------------------------------------------------------
-- create_book — new book for the caller
-- ---------------------------------------------------------------------
create function public.create_book(
  p_title     text,
  p_language  text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := public.require_user();
  v_id   uuid;
begin
  if p_title is null or length(btrim(p_title)) not between 1 and 200 then
    raise exception 'INVALID_BOOK' using detail = 'title must be 1 to 200 characters.';
  end if;
  if p_language is not null and p_language not in ('en', 'ko', 'ja') then
    raise exception 'INVALID_BOOK' using detail = 'language must be en, ko or ja.';
  end if;

  insert into public.books (user_id, title, language)
  values (v_uid, btrim(p_title), p_language)
  returning id into v_id;
  return v_id;
end;
$$;


-- ---------------------------------------------------------------------
-- register_book_page — register (or update) a page of a book
--   Same text as the latest version => that version is returned (is_new = false).
--   Different text                  => new version row, linked to the previous one.
--   Use the returned page_id for word lists, summaries and paragraphs.
-- ---------------------------------------------------------------------
create function public.register_book_page(
  p_book_id         uuid,
  p_page_number     int,
  p_language        text,
  p_ocr_text        text,
  p_confirmed_text  text,
  p_image_hash      text default null
)
returns table (
  page_id       uuid,
  version       int,
  content_hash  text,
  is_new        boolean
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid     uuid := public.require_user();
  v_book    public.books%rowtype;
  v_hash    text;
  v_img     text := nullif(lower(btrim(p_image_hash)), '');
  v_latest  public.source_pages%rowtype;
  v_id      uuid;
begin
  -- lock the book: two requests for the same page can't create the same version
  select * into v_book from public.books b where b.id = p_book_id and b.user_id = v_uid for update;
  if v_book.id is null then
    raise exception 'BOOK_NOT_FOUND' using hint = 'book_id does not exist or belongs to another user.';
  end if;
  if p_page_number is null or p_page_number not between 1 and 100000 then
    raise exception 'INVALID_PAGE' using detail = 'page_number must be 1 to 100,000.';
  end if;
  if p_language is null or p_language not in ('en','ko','ja')
     or length(p_confirmed_text) > 15000 or length(p_ocr_text) > 15000 then
    raise exception 'INVALID_PAGE';
  end if;
  if v_book.language is not null and v_book.language <> p_language then
    raise exception 'LANGUAGE_MISMATCH' using detail = 'page language differs from the book language.';
  end if;
  if p_confirmed_text is null or public.normalize_text(p_confirmed_text) = '' then
    raise exception 'EMPTY_TEXT' using hint = 'confirmed_text is empty; ask the user to re-scan.';
  end if;
  if v_img is not null and v_img !~ '^[0-9a-f]{64}$' then
    raise exception 'INVALID_PAGE' using detail = 'image_hash must be a SHA-256 hex string.';
  end if;

  v_hash := public.text_hash(p_confirmed_text);

  select * into v_latest from public.source_pages sp
   where sp.book_id = p_book_id and sp.page_number = p_page_number
   order by sp.version desc limit 1;

  if v_latest.id is not null and v_latest.content_hash = v_hash then
    return query select v_latest.id, v_latest.version, v_hash, false;
    return;
  end if;

  insert into public.source_pages
    (user_id, book_id, page_number, version, prev_page_id, language, image_hash, ocr_text, confirmed_text, content_hash)
  values
    (v_uid, p_book_id, p_page_number, coalesce(v_latest.version, 0) + 1, v_latest.id,
     p_language, v_img, coalesce(p_ocr_text, p_confirmed_text), p_confirmed_text, v_hash)
  returning id into v_id;

  return query select v_id, coalesce(v_latest.version, 0) + 1, v_hash, true;
end;
$$;


-- ---------------------------------------------------------------------
-- save_page_chunks — call after the user saves a word list for a book page
--   p_chunks: [{"chunk_index":0, "content":"...", "embedding":[0.01, ...]}, ...]
--   Only the LATEST version of a book page can be indexed.
--   Same page + model already saved => nothing is written (is_new = false).
-- ---------------------------------------------------------------------
create function public.save_page_chunks(
  p_page_id      uuid,
  p_embed_model  text,
  p_chunks       jsonb
)
returns table (
  saved_count  int,
  is_new       boolean,
  dims         int
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := public.require_user();
  v_model  text := btrim(p_embed_model);
  v_page   public.source_pages%rowtype;
  v_item   jsonb;
  v_vec    extensions.vector;
  v_dims   int;
  v_first  int;
  v_seen   int[] := '{}';
  v_idx    int;
  v_n      int := 0;
begin
  select * into v_page from public.source_pages sp where sp.id = p_page_id and sp.user_id = v_uid;
  if v_page.id is null then
    raise exception 'PAGE_NOT_FOUND' using hint = 'page_id does not exist or belongs to another user.';
  end if;
  if v_page.book_id is null then
    raise exception 'PAGE_NOT_IN_BOOK' using hint = 'register the page with register_book_page first.';
  end if;
  if exists (select 1 from public.source_pages n
              where n.book_id = v_page.book_id and n.page_number = v_page.page_number
                and n.version > v_page.version) then
    raise exception 'OUTDATED_VERSION' using hint = 'a newer version of this page exists; index that one.';
  end if;
  if coalesce(v_model, '') = '' or length(v_model) > 200 then
    raise exception 'MISSING_MODEL_INFO';
  end if;
  if p_chunks is null or jsonb_typeof(p_chunks) <> 'array'
     or jsonb_array_length(p_chunks) = 0 or jsonb_array_length(p_chunks) > 500 then
    raise exception 'INVALID_CHUNKS' using detail = 'p_chunks must be a JSON array of 1 to 500 items.';
  end if;

  if exists (select 1 from public.page_chunks c
              where c.page_id = p_page_id and c.user_id = v_uid and c.embed_model = v_model) then
    return query
      select count(*)::int, false, max(extensions.vector_dims(c.embedding))
        from public.page_chunks c
       where c.page_id = p_page_id and c.user_id = v_uid and c.embed_model = v_model;
    return;
  end if;

  for v_item in select * from jsonb_array_elements(p_chunks) loop
    if jsonb_typeof(v_item) <> 'object'
       or jsonb_typeof(v_item->'chunk_index') <> 'number'
       or jsonb_typeof(v_item->'content') <> 'string'
       or jsonb_typeof(v_item->'embedding') <> 'array' then
      raise exception 'INVALID_CHUNKS' using detail = 'each item needs chunk_index (number), content (string), embedding (array).';
    end if;

    v_idx := (v_item->>'chunk_index')::int;
    if v_idx < 0 or v_idx = any (v_seen) then
      raise exception 'INVALID_CHUNKS' using detail = 'chunk_index must be >= 0 and unique.';
    end if;
    v_seen := v_seen || v_idx;

    if length(btrim(v_item->>'content')) not between 1 and 4000 then
      raise exception 'INVALID_CHUNKS' using detail = 'content must be 1 to 4,000 characters.';
    end if;

    begin
      v_vec := (v_item->>'embedding')::extensions.vector;
    exception when others then
      raise exception 'INVALID_EMBEDDING' using detail = 'embedding must be an array of numbers.';
    end;
    v_dims := extensions.vector_dims(v_vec);
    if v_dims > 4096 then
      raise exception 'INVALID_EMBEDDING' using detail = 'embedding has more than 4,096 dimensions.';
    end if;
    if v_first is null then
      v_first := v_dims;
    elsif v_dims <> v_first then
      raise exception 'INVALID_EMBEDDING' using detail = 'all embeddings in one call must have the same dimension.';
    end if;

    insert into public.page_chunks (user_id, page_id, chunk_index, content, embedding, embed_model)
    values (v_uid, p_page_id, v_idx, btrim(v_item->>'content'), v_vec, v_model);
    v_n := v_n + 1;
  end loop;

  return query select v_n, true, v_first;
end;
$$;


-- ---------------------------------------------------------------------
-- match_book_paragraphs — RAG search inside ONE book of the caller
--   Only the latest version of each page is searched. If the latest version
--   is not indexed yet, that page returns nothing (older versions are never used).
--   Only rows with the same embed_model and dimension as the query are compared.
--   similarity = 1 - cosine distance. Most similar first.
--   page_id is also the text version ID (each version is its own source_pages row).
-- ---------------------------------------------------------------------
create function public.match_book_paragraphs(
  p_book_id          uuid,
  p_query_embedding  extensions.vector,
  p_match_count      int  default 3,
  p_embed_model      text default 'qwen3-embedding:0.6b'
)
returns table (
  paragraph_id  bigint,
  page_id       uuid,
  page_number   int,
  version       int,
  chunk_index   int,
  content       text,
  similarity    double precision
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
  if p_query_embedding is null then
    raise exception 'INVALID_EMBEDDING' using detail = 'query embedding is required.';
  end if;
  if coalesce(btrim(p_embed_model), '') = '' then
    raise exception 'MISSING_MODEL_INFO';
  end if;
  if p_match_count is null or p_match_count not between 1 and 20 then
    raise exception 'INVALID_SETTINGS' using detail = 'p_match_count must be 1 to 20.';
  end if;

  return query
    select c.id, sp.id, sp.page_number, sp.version, c.chunk_index, c.content,
           1 - (c.embedding operator(extensions.<=>) p_query_embedding) as similarity
      from public.page_chunks c
      join public.source_pages sp on sp.id = c.page_id
     where c.user_id = v_uid
       and sp.book_id = p_book_id
       and not exists (select 1 from public.source_pages n
                        where n.book_id = sp.book_id and n.page_number = sp.page_number
                          and n.version > sp.version)
       and c.embed_model = btrim(p_embed_model)
       and extensions.vector_dims(c.embedding) = extensions.vector_dims(p_query_embedding)
     order by c.embedding operator(extensions.<=>) p_query_embedding
     limit p_match_count;
end;
$$;


-- ---------------------------------------------------------------------
-- get_book_pages — pages of one book (latest version only) + index status
--   indexed = paragraphs saved for this version with p_embed_model.
--   Use it to show the page list and to find pages that still need indexing.
-- ---------------------------------------------------------------------
create function public.get_book_pages(
  p_book_id      uuid,
  p_embed_model  text default 'qwen3-embedding:0.6b'
)
returns table (
  page_id          uuid,
  page_number      int,
  version          int,
  language         text,
  content_hash     text,
  created_at       timestamptz,
  paragraph_count  int,
  indexed          boolean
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

  return query
    select sp.id, sp.page_number, sp.version, sp.language, sp.content_hash, sp.created_at,
           coalesce(cc.n, 0)::int, coalesce(cc.n, 0) > 0
      from public.source_pages sp
      left join lateral (select count(*) as n from public.page_chunks c
                          where c.page_id = sp.id and c.user_id = v_uid
                            and c.embed_model = btrim(p_embed_model)) cc on true
     where sp.book_id = p_book_id and sp.user_id = v_uid
       and not exists (select 1 from public.source_pages n
                        where n.book_id = sp.book_id and n.page_number = sp.page_number
                          and n.version > sp.version)
     order by sp.page_number;
end;
$$;

revoke all on function public.create_book(text, text) from public, anon;
revoke all on function public.register_book_page(uuid, int, text, text, text, text) from public, anon;
revoke all on function public.save_page_chunks(uuid, text, jsonb) from public, anon;
revoke all on function public.match_book_paragraphs(uuid, extensions.vector, int, text) from public, anon;
revoke all on function public.get_book_pages(uuid, text) from public, anon;
grant execute on function public.create_book(text, text) to authenticated;
grant execute on function public.register_book_page(uuid, int, text, text, text, text) to authenticated;
grant execute on function public.save_page_chunks(uuid, text, jsonb) to authenticated;
grant execute on function public.match_book_paragraphs(uuid, extensions.vector, int, text) to authenticated;
grant execute on function public.get_book_pages(uuid, text) to authenticated;