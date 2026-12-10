-- =====================================================================
-- MIRI (미리) — RPC functions v1 (for schema v0.3)
-- Save as: database/supabase/migrations/<timestamp>_rpc_functions.sql
--
-- All writes go through these functions. Each call is ONE transaction:
-- if anything fails, nothing is saved.
--
-- Called by:  supabase.rpc('<function>', { p_...: ... })  with the USER's JWT.
-- Every function checks auth.uid(); anonymous (guest) users are fine.
--
-- Assumed LLM entry format (pending confirmation from AI owner):
--   [{ "lemma": "run", "reading": null, "surface_form": "ran",
--      "context_meaning": "달려가다", "example_sentence": "She ran ...",
--      "meaning_check": "pass" }]      -- meaning_check optional
--
-- Defaults when a setting is not given (pending team confirmation):
--   level           → profile.default_level      → 'intermediate'
--   requested_count → profile.default_word_count → 10
--   meaning_language→ profile.meaning_language   (default 'ko')
-- =====================================================================


-- ---------------------------------------------------------------------
-- Internal helpers (not callable by app users)
-- ---------------------------------------------------------------------

-- Text normalization used for content_hash AND the in_source check:
-- NFKC (unifies full/half-width), then remove ALL whitespace/line breaks.
create function public.normalize_text(p_text text)
returns text
language sql
immutable
strict
set search_path = ''
as $$
  select regexp_replace(normalize(p_text, NFKC), '\s+', '', 'g');
$$;

create function public.text_hash(p_text text)
returns text
language sql
immutable
strict
set search_path = ''
as $$
  select encode(sha256(convert_to(public.normalize_text(p_text), 'UTF8')), 'hex');
$$;

-- Returns the caller's user id, or raises if not signed in.
create function public.require_user()
returns uuid
language plpgsql
stable
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'NOT_AUTHENTICATED' using hint = 'Sign in (anonymous sign-in is fine) and call with the user JWT.';
  end if;
  return v_uid;
end;
$$;

revoke all on function public.normalize_text(text) from public;
revoke all on function public.text_hash(text)      from public;
revoke all on function public.require_user()       from public;


-- ---------------------------------------------------------------------
-- 1. find_page_by_image — call BEFORE OCR
--    Same user + same uploaded file (image_hash) => return that page, skip OCR.
--    Returns 0 rows if not found.
-- ---------------------------------------------------------------------
create function public.find_page_by_image(p_image_hash text)
returns table (
  page_id         uuid,
  language        text,
  ocr_text        text,
  confirmed_text  text,
  content_hash    text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.require_user();
begin
  return query
    select sp.id, sp.language, sp.ocr_text, sp.confirmed_text, sp.content_hash
    from public.source_pages sp
    where sp.user_id = v_uid
      and sp.image_hash = lower(btrim(p_image_hash))
    order by sp.created_at desc
    limit 1;
end;
$$;


-- ---------------------------------------------------------------------
-- 2. upsert_source_page — call AFTER OCR and the user's text check
--    Same user + same normalized text => returns the existing page.
-- ---------------------------------------------------------------------
create function public.upsert_source_page(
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
declare
  v_uid   uuid := public.require_user();
  v_hash  text;
  v_img   text := nullif(lower(btrim(p_image_hash)), '');
  v_id    uuid;
begin
  if p_confirmed_text is null or public.normalize_text(p_confirmed_text) = '' then
    raise exception 'EMPTY_TEXT' using hint = 'confirmed_text is empty; ask the user to re-scan.';
  end if;

  v_hash := public.text_hash(p_confirmed_text);

  insert into public.source_pages (user_id, language, image_hash, ocr_text, confirmed_text, content_hash)
  values (v_uid, p_language, v_img, coalesce(p_ocr_text, p_confirmed_text), p_confirmed_text, v_hash)
  on conflict on constraint source_pages_user_hash_key do nothing
  returning id into v_id;

  if v_id is not null then
    return query select v_id, v_hash, true;
    return;
  end if;

  -- already existed: remember this file's hash too, so the next upload skips OCR
  update public.source_pages sp
     set image_hash = coalesce(sp.image_hash, v_img)
   where sp.user_id = v_uid and sp.content_hash = v_hash
  returning sp.id into v_id;

  return query select v_id, v_hash, false;
end;
$$;


-- ---------------------------------------------------------------------
-- Internal: resolve generation settings (explicit value > profile default > fallback)
-- ---------------------------------------------------------------------
create function public.resolve_settings(
  p_uid               uuid,
  p_meaning_language  text,
  p_level             text,
  p_requested_count   int,
  out meaning_language text,
  out level            text,
  out requested_count  int
)
language sql
stable
set search_path = ''
as $$
  select
    coalesce(p_meaning_language, pr.meaning_language, 'ko'),
    coalesce(p_level, pr.default_level, 'intermediate'),
    coalesce(p_requested_count, pr.default_word_count, 10)
  from (select 1) one
  left join public.profiles pr on pr.id = p_uid;
$$;

revoke all on function public.resolve_settings(uuid, text, text, int) from public;


-- ---------------------------------------------------------------------
-- 3. get_cached_generation — call BEFORE the LLM
--    Always returns exactly 1 row:
--      cache_hit = true  -> entries is the cached result, skip the LLM
--      cache_hit = false -> call the LLM with the returned (resolved) settings
--    The cache is shared across ALL users.
-- ---------------------------------------------------------------------
create function public.get_cached_generation(
  p_page_id           uuid,
  p_llm_model         text,
  p_prompt_version    text,
  p_meaning_language  text default null,
  p_level             text default null,
  p_requested_count   int  default null
)
returns table (
  cache_hit         boolean,
  generation_id     uuid,
  entries           jsonb,
  language          text,
  meaning_language  text,
  level             text,
  requested_count   int
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := public.require_user();
  v_page  public.source_pages%rowtype;
  v_set   record;
  v_gen   public.llm_generations%rowtype;
begin
  select * into v_page from public.source_pages sp
   where sp.id = p_page_id and sp.user_id = v_uid;
  if not found then
    raise exception 'PAGE_NOT_FOUND' using hint = 'page_id does not exist or belongs to another user.';
  end if;

  select * into v_set from public.resolve_settings(v_uid, p_meaning_language, p_level, p_requested_count);

  select * into v_gen from public.llm_generations g
   where g.content_hash     = v_page.content_hash
     and g.language         = v_page.language
     and g.meaning_language = v_set.meaning_language
     and g.level            = v_set.level
     and g.requested_count  = v_set.requested_count
     and g.llm_model        = p_llm_model
     and g.prompt_version   = p_prompt_version;

  return query select
    v_gen.id is not null, v_gen.id, v_gen.entries,
    v_page.language, v_set.meaning_language, v_set.level, v_set.requested_count;
end;
$$;


-- ---------------------------------------------------------------------
-- 4. create_vocab_list — call AFTER the LLM (or after a cache hit)
--    - cache hit:  p_entries is ignored; the cached result is used
--    - cache miss: p_entries (LLM output) is validated, cleaned and stored
--      in the shared cache, then copied into the user's list
--    Cleaning: lemma lowercased/trimmed, duplicate lemmas removed (first kept),
--    list cut to requested_count, in_source computed by the DB.
--    Any invalid entry => error, nothing saved.
-- ---------------------------------------------------------------------
create function public.create_vocab_list(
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
begin
  select * into v_page from public.source_pages sp
   where sp.id = p_page_id and sp.user_id = v_uid;
  if not found then
    raise exception 'PAGE_NOT_FOUND' using hint = 'page_id does not exist or belongs to another user.';
  end if;

  if coalesce(btrim(p_llm_model), '') = '' or coalesce(btrim(p_prompt_version), '') = '' then
    raise exception 'MISSING_MODEL_INFO' using hint = 'p_llm_model and p_prompt_version are required.';
  end if;

  select * into v_set from public.resolve_settings(v_uid, p_meaning_language, p_level, p_requested_count);

  -- 1) shared cache lookup
  select g.id into v_gen_id from public.llm_generations g
   where g.content_hash     = v_page.content_hash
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

    v_norm_page := public.normalize_text(v_page.confirmed_text);

    for v_item in select value from jsonb_array_elements(p_entries) loop
      v_idx := v_idx + 1;
      if jsonb_typeof(v_item) <> 'object' then
        raise exception 'INVALID_ENTRY' using detail = format('entry %s is not an object', v_idx);
      end if;

      v_lemma   := lower(btrim(normalize(coalesce(v_item->>'lemma', ''), NFKC)));
      v_surface := btrim(coalesce(v_item->>'surface_form', ''));
      v_meaning := btrim(coalesce(v_item->>'context_meaning', ''));
      v_example := btrim(coalesce(v_item->>'example_sentence', ''));
      v_reading := nullif(btrim(coalesce(v_item->>'reading', '')), '');
      v_check   := coalesce(v_item->>'meaning_check', 'unchecked');

      if v_lemma = '' or v_surface = '' or v_meaning = '' or v_example = '' then
        raise exception 'INVALID_ENTRY'
          using detail = format('entry %s: lemma, surface_form, context_meaning, example_sentence are required', v_idx);
      end if;
      if v_check not in ('unchecked', 'pass', 'fail') then
        raise exception 'INVALID_ENTRY'
          using detail = format('entry %s: meaning_check must be unchecked, pass or fail', v_idx);
      end if;

      if v_page.language <> 'ja' then
        v_reading := null;                       -- reading only exists for Japanese
      end if;

      v_key := v_lemma || '|' || coalesce(v_reading, '');
      continue when v_key = any (v_seen);        -- duplicate lemma: keep the first
      v_seen := v_seen || v_key;

      v_clean := v_clean || jsonb_build_object(
        'lemma',            v_lemma,
        'reading',          v_reading,
        'surface_form',     v_surface,
        'context_meaning',  v_meaning,
        'example_sentence', v_example,
        'in_source',        strpos(v_norm_page, public.normalize_text(v_example)) > 0,
        'meaning_check',    v_check
      );

      exit when jsonb_array_length(v_clean) >= v_set.requested_count;  -- never more than requested
    end loop;

    if jsonb_array_length(v_clean) = 0 then
      raise exception 'NO_VALID_ENTRIES' using hint = 'The LLM returned no usable words for this page.';
    end if;

    -- 3) store in the shared cache (another request may have just stored it)
    insert into public.llm_generations
      (content_hash, language, meaning_language, level, requested_count, llm_model, prompt_version, entries)
    values
      (v_page.content_hash, v_page.language, v_set.meaning_language, v_set.level,
       v_set.requested_count, p_llm_model, p_prompt_version, v_clean)
    on conflict on constraint llm_generations_cache_key do nothing
    returning id into v_gen_id;

    if v_gen_id is null then
      v_hit := true;
      select g.id into v_gen_id from public.llm_generations g
       where g.content_hash     = v_page.content_hash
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

    insert into public.vocab_entries
      (list_id, word_id, surface_form, context_meaning, example_sentence, position, in_source, meaning_check)
    values
      (v_list_id, v_word_id, v_item->>'surface_form', v_item->>'context_meaning',
       v_item->>'example_sentence', v_pos, (v_item->>'in_source')::boolean, v_item->>'meaning_check');
  end loop;

  return query select v_list_id, v_gen_id, v_pos, v_hit;
end;
$$;


-- ---------------------------------------------------------------------
-- 5. save_vocab_list — user presses Save
--    Sets saved_at (first save time is kept) and optionally renames.
-- ---------------------------------------------------------------------
create function public.save_vocab_list(
  p_list_id  uuid,
  p_title    text default null
)
returns table (
  list_id   uuid,
  title     text,
  saved_at  timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := public.require_user();
begin
  return query
    update public.vocab_lists vl
       set saved_at = coalesce(vl.saved_at, now()),
           title    = coalesce(nullif(btrim(p_title), ''), vl.title)
     where vl.id = p_list_id and vl.user_id = v_uid
    returning vl.id, vl.title, vl.saved_at;

  if not found then
    raise exception 'LIST_NOT_FOUND' using hint = 'list_id does not exist or belongs to another user.';
  end if;
end;
$$;


-- ---------------------------------------------------------------------
-- Permissions: only signed-in users (incl. anonymous) may call the 5 RPCs.
-- Supabase grants EXECUTE to anon/authenticated by default, so revoke first.
-- ---------------------------------------------------------------------
revoke all on function public.find_page_by_image(text)                                   from public, anon;
revoke all on function public.upsert_source_page(text, text, text, text)                 from public, anon;
revoke all on function public.get_cached_generation(uuid, text, text, text, text, int)   from public, anon;
revoke all on function public.create_vocab_list(uuid, text, text, jsonb, text, text, int, text) from public, anon;
revoke all on function public.save_vocab_list(uuid, text)                                from public, anon;

grant execute on function public.find_page_by_image(text)                                   to authenticated;
grant execute on function public.upsert_source_page(text, text, text, text)                 to authenticated;
grant execute on function public.get_cached_generation(uuid, text, text, text, text, int)   to authenticated;
grant execute on function public.create_vocab_list(uuid, text, text, jsonb, text, text, int, text) to authenticated;
grant execute on function public.save_vocab_list(uuid, text)                                to authenticated;

-- helpers: not callable from the app
revoke all on function public.normalize_text(text)                     from anon, authenticated;
revoke all on function public.text_hash(text)                          from anon, authenticated;
revoke all on function public.require_user()                           from anon, authenticated;
revoke all on function public.resolve_settings(uuid, text, text, int)  from anon, authenticated;