-- Default learning level when neither the request nor the user's profile sets one:
-- 'intermediate' -> 'beginner' (agreed with backend, which also defaults to beginner).
-- Same function as in rpc_hardening; only the fallback value changes.

create or replace function public.resolve_settings(
  p_uid uuid, p_meaning_language text, p_level text, p_requested_count int,
  out meaning_language text, out level text, out requested_count int
) returns record language plpgsql stable set search_path = '' as $$
begin
  select coalesce(p_meaning_language, pr.meaning_language, 'ko'),
         coalesce(p_level, pr.default_level, 'beginner'),
         coalesce(p_requested_count, pr.default_word_count, 10)
  into meaning_language, level, requested_count
  from (select 1) one left join public.profiles pr on pr.id = p_uid;

  if meaning_language not in ('en','ko','ja')
     or level not in ('beginner','intermediate','advanced')
     or requested_count not between 1 and 50 then
    raise exception 'INVALID_SETTINGS';
  end if;
end;
$$;

revoke all on function public.resolve_settings(uuid, text, text, int) from public, anon, authenticated;