-- =====================================================================
-- MIRI — fixes from Supabase security / performance advisors (2026-10-21)
-- Save as: database/supabase/migrations/<timestamp>_security_index_fixes.sql
--
-- 1) Trigger-only functions must not be callable through the API (/rest/v1/rpc/...).
--    Revoking EXECUTE does not stop the trigger: triggers run regardless.
-- 2) Indexes for foreign keys used when a page / word is deleted.
--
-- Intentionally NOT changed (by design, see database/RPC.md):
--  - SECURITY DEFINER RPCs callable by signed-in users: writes only go through
--    these functions, and every one checks ownership with auth.uid().
--  - llm_generations has RLS on and no policy: nobody reads the cache directly.
--  - Policies that allow anonymous (guest) users: guests are real users and
--    must see their own data.
-- =====================================================================

-- 1) sign-up trigger function: only the trigger should run it
revoke all on function public.handle_new_user() from public, anon, authenticated;

-- Supabase-created helper for the "automatic RLS" project option (event trigger)
do $$
begin
  if exists (select 1 from pg_proc where proname = 'rls_auto_enable'
             and pronamespace = 'public'::regnamespace) then
    execute 'revoke all on function public.rls_auto_enable() from public, anon, authenticated';
  end if;
end $$;

-- 2) foreign key indexes
create index if not exists vocab_lists_page_user_idx       on public.vocab_lists (page_id, user_id);
create index if not exists page_text_results_page_user_idx on public.page_text_results (page_id, user_id);
create index if not exists user_words_word_idx             on public.user_words (word_id);