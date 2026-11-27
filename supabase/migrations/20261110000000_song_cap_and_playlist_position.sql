-- ============================================================
-- 20261110000000_song_cap_and_playlist_position.sql
--
-- Makes two upload-song/playlists guarantees EXACT at the database
-- level (the Edge Function's check-then-insert can race):
--
--  1. Per-user song cap: a BEFORE INSERT trigger raises when the
--     user is already at the limit. A row lock on app_config
--     serializes concurrent uploads, so the cap can never be
--     overshot, even by parallel requests.
--  2. Playlist positions: a BEFORE INSERT trigger computes
--     position = max(position)+1 atomically (advisory lock per
--     playlist), so two parallel "add song" calls can never land
--     the same position.
--
-- Safe on existing data: nothing is rewritten; only future inserts
-- are affected. Idempotent (create or replace + drop trigger if
-- exists + create trigger).
--
-- EXECUTE is revoked from anon/authenticated: only the service_role
-- (Edge Functions) performs these inserts anyway, and nobody can
-- call the functions directly to probe values.
-- ============================================================

-- ------------------------------------------------------------
-- 1) exact per-user song cap
-- ------------------------------------------------------------
create or replace function public.enforce_song_cap()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  cap integer;
  n integer;
begin
  -- lock the single config row: concurrent inserts queue up here,
  -- which is exactly the serialization the cap needs
  select max_songs_per_user into cap from public.app_config where id = 1 for update;
  if cap is null then cap := 200; end if;

  select count(*) into n from public.songs where user_id = new.user_id;
  if n >= cap then
    raise exception 'song cap reached: this member already has % songs (limit %)', n, cap
      using errcode = 'P0004';
  end if;
  return new;
end;
$$;

revoke execute on function public.enforce_song_cap() from public, anon, authenticated;
grant execute on function public.enforce_song_cap() to service_role;

drop trigger if exists songs_enforce_cap on public.songs;
create trigger songs_enforce_cap
  before insert on public.songs
  for each row execute function public.enforce_song_cap();

-- ------------------------------------------------------------
-- 2) atomic playlist positions (no duplicate positions, ever)
-- ------------------------------------------------------------
create or replace function public.playlist_song_position()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- serialize inserts into the same playlist: the advisory lock is
  -- held for the whole transaction, so two parallel adds compute
  -- their positions one after the other, never the same one
  perform pg_advisory_xact_lock(hashtext('playlist:' || new.playlist_id::text));

  select coalesce(max(position), -1) + 1 into new.position
    from public.playlist_songs where playlist_id = new.playlist_id;

  return new;
end;
$$;

revoke execute on function public.playlist_song_position() from public, anon, authenticated;
grant execute on function public.playlist_song_position() to service_role;

drop trigger if exists playlist_songs_position on public.playlist_songs;
create trigger playlist_songs_position
  before insert on public.playlist_songs
  for each row execute function public.playlist_song_position();
