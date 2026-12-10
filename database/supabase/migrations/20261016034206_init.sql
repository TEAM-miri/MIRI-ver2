-- =====================================================================
-- MIRI (미리) — DB schema v0.3 (Supabase / PostgreSQL)
-- Use as the init migration: database/supabase/migrations/<timestamp>_init.sql
-- Assumes: "Enable automatic RLS" ON, "Automatically expose new tables" OFF.
-- Write functions (RPC) are NOT included here — schema only.
--
-- Supported languages: en, ko, ja
--
-- Changes from v0.2:
--   + profiles.meaning_language: language the user wants meanings in (default ko)
--   + llm_generations.meaning_language, added to the global cache key
--   + words.reading: Japanese reading (kana); NULL for en/ko
--   ~ words unique key: (language, lemma, reading), NULLS NOT DISTINCT
--   ~ language columns limited to ('en','ko','ja')
--
-- Text normalization rule (implemented in RPC functions, not here):
--   NFKC + remove ALL whitespace/line breaks, used for content_hash and the
--   in_source check, so languages without spaces (ja) behave consistently.
-- =====================================================================


-- ---------------------------------------------------------------------
-- 1. profiles — one row per auth user (anonymous/guest users included)
-- ---------------------------------------------------------------------
create table public.profiles (
  id                  uuid primary key references auth.users (id) on delete cascade,
  default_level       text,
  default_word_count  int,
  meaning_language    text not null default 'ko',
  created_at          timestamptz not null default now(),

  constraint profiles_default_level_check
    check (default_level in ('beginner', 'intermediate', 'advanced')),
  constraint profiles_default_word_count_check
    check (default_word_count between 1 and 50),
  constraint profiles_meaning_language_check
    check (meaning_language in ('en', 'ko', 'ja'))
);


-- ---------------------------------------------------------------------
-- 2. source_pages — OCR'd book page text (private to each user)
-- ---------------------------------------------------------------------
create table public.source_pages (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references public.profiles (id) on delete cascade,
  language        text not null,                                         -- language of the page text
  image_hash      text,                                                  -- SHA-256 of uploaded file (pre-OCR check)
  image_path      text,                                                  -- temporary; image deleted after OCR => NULL
  ocr_text        text not null,
  confirmed_text  text not null,
  content_hash    text not null,                                         -- SHA-256 of normalized confirmed_text
  created_at      timestamptz not null default now(),

  constraint source_pages_language_check
    check (language in ('en', 'ko', 'ja')),
  constraint source_pages_image_hash_check
    check (image_hash ~ '^[0-9a-f]{64}$'),
  constraint source_pages_confirmed_text_check
    check (length(btrim(confirmed_text)) > 0),
  constraint source_pages_content_hash_check
    check (content_hash ~ '^[0-9a-f]{64}$'),
  constraint source_pages_user_hash_key unique (user_id, content_hash),   -- same user, same text => one page
  constraint source_pages_id_user_key   unique (id, user_id)              -- target for vocab_lists ownership FK
);

-- "has this user already uploaded this exact file?" => skip OCR
create index source_pages_user_image_idx
  on public.source_pages (user_id, image_hash)
  where image_hash is not null;


-- ---------------------------------------------------------------------
-- 3. llm_generations — GLOBAL LLM result cache (shared by all users)
--    No user_id. Same text + same settings => reuse, no LLM call.
--    Not readable by app users directly; only RPC functions touch it.
-- ---------------------------------------------------------------------
create table public.llm_generations (
  id                uuid primary key default gen_random_uuid(),
  content_hash      text not null,
  language          text not null,                                       -- language of the source text
  meaning_language  text not null,                                       -- language the meanings are written in
  level             text not null,
  requested_count   int  not null,
  llm_model         text not null,
  prompt_version    text not null,
  entries           jsonb not null,                                      -- validated LLM output (array)
  created_at        timestamptz not null default now(),

  constraint llm_generations_content_hash_check
    check (content_hash ~ '^[0-9a-f]{64}$'),
  constraint llm_generations_language_check
    check (language in ('en', 'ko', 'ja')),
  constraint llm_generations_meaning_language_check
    check (meaning_language in ('en', 'ko', 'ja')),
  constraint llm_generations_level_check
    check (level in ('beginner', 'intermediate', 'advanced')),
  constraint llm_generations_requested_count_check
    check (requested_count between 1 and 50),
  constraint llm_generations_entries_check
    check (jsonb_typeof(entries) = 'array'),

  -- global cache key
  constraint llm_generations_cache_key
    unique (content_hash, language, meaning_language, level, requested_count, llm_model, prompt_version)
);


-- ---------------------------------------------------------------------
-- 4. vocab_lists — a user's vocabulary list (one per page + generation)
-- ---------------------------------------------------------------------
create table public.vocab_lists (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null references public.profiles (id) on delete cascade,
  page_id        uuid not null,
  generation_id  uuid not null references public.llm_generations (id),
  title          text not null,
  saved_at       timestamptz,                                            -- NULL = generated but not saved
  created_at     timestamptz not null default now(),

  constraint vocab_lists_title_check
    check (length(btrim(title)) > 0),

  -- a list can only point at a page owned by the same user
  constraint vocab_lists_page_owner_fkey
    foreign key (page_id, user_id) references public.source_pages (id, user_id) on delete cascade,

  -- one list per page per generation
  constraint vocab_lists_page_generation_key unique (page_id, generation_id)
);

create index vocab_lists_user_saved_idx on public.vocab_lists (user_id, saved_at desc);
create index vocab_lists_generation_idx on public.vocab_lists (generation_id);


-- ---------------------------------------------------------------------
-- 5. words — shared lemma dictionary
-- ---------------------------------------------------------------------
create table public.words (
  id        bigint generated always as identity primary key,
  language  text not null,
  lemma     text not null,                                               -- dictionary form (e.g. run, 먹다, 食べる)
  reading   text,                                                        -- ja only: kana reading (e.g. たべる)

  constraint words_language_check
    check (language in ('en', 'ko', 'ja')),
  constraint words_lemma_check
    check (lemma = lower(btrim(lemma)) and length(lemma) > 0),
  constraint words_reading_check
    check (reading is null or (language = 'ja' and length(btrim(reading)) > 0)),

  -- NULLS NOT DISTINCT: for en/ko (reading NULL), (language, lemma) stays unique
  constraint words_language_lemma_reading_key
    unique nulls not distinct (language, lemma, reading)
);


-- ---------------------------------------------------------------------
-- 6. vocab_entries — words inside a user's list
--    (copied from llm_generations.entries when the list is created,
--     so each user can delete entries without affecting the shared cache)
-- ---------------------------------------------------------------------
create table public.vocab_entries (
  id                uuid primary key default gen_random_uuid(),
  list_id           uuid    not null references public.vocab_lists (id) on delete cascade,
  word_id           bigint  not null references public.words (id),
  surface_form      text    not null,
  context_meaning   text    not null,
  example_sentence  text    not null,
  position          int     not null,
  in_source         boolean not null,                                    -- computed after normalization
  meaning_check     text    not null default 'unchecked',

  constraint vocab_entries_position_check
    check (position >= 1),
  constraint vocab_entries_meaning_check_check
    check (meaning_check in ('unchecked', 'pass', 'fail')),
  constraint vocab_entries_list_word_key     unique (list_id, word_id),  -- no duplicate word in a list
  constraint vocab_entries_list_position_key unique (list_id, position)
);

create index vocab_entries_word_idx on public.vocab_entries (word_id);  -- cross-book word lookup


-- ---------------------------------------------------------------------
-- 7. user_words — PHASE 2 (per-user word history)
-- ---------------------------------------------------------------------
create table public.user_words (
  user_id        uuid   not null references public.profiles (id) on delete cascade,
  word_id        bigint not null references public.words (id),
  seen_count     int    not null default 1,
  status         text   not null default 'learning',
  first_seen_at  timestamptz not null default now(),
  last_seen_at   timestamptz not null default now(),

  constraint user_words_seen_count_check check (seen_count >= 1),
  constraint user_words_status_check     check (status in ('learning', 'known')),
  primary key (user_id, word_id)
);


-- =====================================================================
-- Auto-create profile on sign-up (anonymous/guest or registered)
-- =====================================================================
create function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id) values (new.id);
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();


-- =====================================================================
-- Row Level Security
-- =====================================================================
alter table public.profiles        enable row level security;
alter table public.source_pages    enable row level security;
alter table public.llm_generations enable row level security;  -- no policies: functions only
alter table public.vocab_lists     enable row level security;
alter table public.words           enable row level security;
alter table public.vocab_entries   enable row level security;
alter table public.user_words      enable row level security;

-- profiles: own row
create policy profiles_select_own on public.profiles
  for select to authenticated using (id = (select auth.uid()));
create policy profiles_update_own on public.profiles
  for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

-- source_pages: read/delete own (inserts go through RPC)
create policy source_pages_select_own on public.source_pages
  for select to authenticated using (user_id = (select auth.uid()));
create policy source_pages_delete_own on public.source_pages
  for delete to authenticated using (user_id = (select auth.uid()));

-- vocab_lists: read/delete own
create policy vocab_lists_select_own on public.vocab_lists
  for select to authenticated using (user_id = (select auth.uid()));
create policy vocab_lists_delete_own on public.vocab_lists
  for delete to authenticated using (user_id = (select auth.uid()));

-- vocab_entries: read/delete if parent list is own
create policy vocab_entries_select_own on public.vocab_entries
  for select to authenticated using (
    exists (select 1 from public.vocab_lists l
            where l.id = list_id and l.user_id = (select auth.uid()))
  );
create policy vocab_entries_delete_own on public.vocab_entries
  for delete to authenticated using (
    exists (select 1 from public.vocab_lists l
            where l.id = list_id and l.user_id = (select auth.uid()))
  );

-- words: readable by any signed-in user (writes via RPC only)
create policy words_select_all on public.words
  for select to authenticated using (true);

-- user_words (phase 2): read own, change status only
create policy user_words_select_own on public.user_words
  for select to authenticated using (user_id = (select auth.uid()));
create policy user_words_update_own on public.user_words
  for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));


-- =====================================================================
-- Grants (needed because "Automatically expose new tables" is OFF)
-- anon gets nothing; guests sign in anonymously => role "authenticated"
-- llm_generations gets NO grants: only RPC functions read/write it
-- =====================================================================
grant select                                                         on public.profiles      to authenticated;
grant update (default_level, default_word_count, meaning_language)   on public.profiles      to authenticated;
grant select, delete                                                 on public.source_pages  to authenticated;
grant select, delete                                                 on public.vocab_lists   to authenticated;
grant select, delete                                                 on public.vocab_entries to authenticated;
grant select                                                         on public.words         to authenticated;
grant select                                                         on public.user_words    to authenticated;
grant update (status)                                                on public.user_words    to authenticated;