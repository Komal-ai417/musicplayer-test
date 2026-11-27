-- ============================================================
-- 0001_init.sql — Our Music base schema (RECONSTRUCTION)
--
-- WHAT THIS IS
--   The complete base schema the application is built on: tables,
--   row-level security policies, the song-staging storage bucket and
--   its policies, and the invite-code sign-up trigger. The app's
--   security model lives here, so the repo now ships it for
--   AUDITABILITY and for FRESH installs (run this first, then the
--   dated migrations in order).
--
-- WHEN *NOT* TO RUN IT
--   If your Supabase project already has the Our Music tables
--   (i.e. the site works today), DO NOT run this file — the objects
--   already exist. It is written for a brand-new project.
--
-- Notes
--   * Everything the browser does goes through Edge Functions with
--     the service role; the RLS policies below are defense in depth
--     for anyone attempting direct table access with the anon /
--     user keys.
--   * app_config is fully RLS-locked (no policies) — only the
--     service role can read it, so the invite code never reaches
--     the browser.
--   * The songs repo layout (songs/<uid>/...) lives on GitHub, not
--     in this database — file_path is just the pointer.
-- ============================================================

-- ------------------------------------------------------------
-- songs
-- ------------------------------------------------------------
create table if not exists public.songs (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users (id) on delete cascade,
  title        text not null,
  artist       text,
  album        text,
  duration_sec integer,
  file_path    text not null,          -- songs/<uid>/<ts>-<slug>.<ext> (GitHub)
  file_size    bigint,
  cover_data   text,                   -- strict data:image/*;base64 URI (regex-checked server-side)
  lyrics       text,                   -- plain text or LRC (added by 20261109000000_add_lyrics.sql)
  created_at   timestamptz not null default now()
);
-- (If the table predates the lyrics migration, that migration adds the column.)

create index if not exists songs_user_idx on public.songs (user_id, created_at desc);

alter table public.songs enable row level security;

create policy "own songs: select"    on public.songs for select    to authenticated using (auth.uid() = user_id);
create policy "own songs: insert"    on public.songs for insert    to authenticated with check (auth.uid() = user_id);
create policy "own songs: update"    on public.songs for update    to authenticated using (auth.uid() = user_id);
create policy "own songs: delete"    on public.songs for delete    to authenticated using (auth.uid() = user_id);

-- ------------------------------------------------------------
-- playlists + playlist_songs
-- ------------------------------------------------------------
create table if not exists public.playlists (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users (id) on delete cascade,
  name       text not null,
  created_at timestamptz not null default now()
);

create index if not exists playlists_user_idx on public.playlists (user_id);

alter table public.playlists enable row level security;

create policy "own playlists: select" on public.playlists for select to authenticated using (auth.uid() = user_id);
create policy "own playlists: insert" on public.playlists for insert to authenticated with check (auth.uid() = user_id);
create policy "own playlists: update" on public.playlists for update to authenticated using (auth.uid() = user_id);
create policy "own playlists: delete" on public.playlists for delete to authenticated using (auth.uid() = user_id);

create table if not exists public.playlist_songs (
  playlist_id uuid not null references public.playlists (id) on delete cascade,
  song_id     uuid not null references public.songs (id)    on delete cascade,
  position    integer not null default 0,
  primary key (playlist_id, song_id)     -- the duplicate-add guard (23505) the Edge Function maps to a friendly error
);

create index if not exists playlist_songs_song_idx on public.playlist_songs (song_id);

alter table public.playlist_songs enable row level security;

create policy "own playlist links: select" on public.playlist_songs for select to authenticated
  using (exists (select 1 from public.playlists p where p.id = playlist_id and p.user_id = auth.uid()));
create policy "own playlist links: insert" on public.playlist_songs for insert to authenticated
  with check (exists (select 1 from public.playlists p where p.id = playlist_id and p.user_id = auth.uid()));
create policy "own playlist links: delete" on public.playlist_songs for delete to authenticated
  using (exists (select 1 from public.playlists p where p.id = playlist_id and p.user_id = auth.uid()));

-- ------------------------------------------------------------
-- app_config (private: no policies -> only service_role can touch it)
-- ------------------------------------------------------------
create table if not exists public.app_config (
  id                 integer primary key default 1,
  invite_code        text not null default 'CHANGE-ME',
  max_songs_per_user integer not null default 200,
  max_upload_mb      integer not null default 20
);

alter table public.app_config enable row level security;
-- deliberately NO policies: anon/authenticated get nothing (service role bypasses RLS)

insert into public.app_config (id, invite_code, max_songs_per_user, max_upload_mb)
values (1, 'CHANGE-ME', 200, 20)
on conflict (id) do nothing;

-- ------------------------------------------------------------
-- invite-code sign-up trigger (auth.users)
--   The invite code travels in signup metadata; this trigger is the
--   ONLY place it is compared — against the private app_config
--   value, which never ships to the browser.
--   SECURITY DEFINER is required so the trigger can read the
--   RLS-locked app_config row while Supabase Auth performs the
--   signup. An empty/missing code in app_config disables the check.
-- ------------------------------------------------------------
create or replace function public.check_invite_code()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  code text;
begin
  select invite_code into code from public.app_config where id = 1;
  if code is null or length(btrim(code)) = 0 then
    return new;                                   -- empty code = open sign-up
  end if;
  if coalesce(new.raw_user_meta_data ->> 'invite_code', '') <> code then
    raise exception 'Invalid invite code' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

-- a trigger on auth.users cannot use "if not exists": drop first
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.check_invite_code();

-- ------------------------------------------------------------
-- song-staging storage bucket (private) + RLS
--   The browser uploads raw audio to song-staging/<uid>/... ;
--   policies confine every user to their OWN folder. The Edge
--   Function (service role) moves the file to GitHub and removes
--   the staged object.
-- ------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('song-staging', 'song-staging', false)
on conflict (id) do nothing;

create policy "staging: own folder upload" on storage.objects for insert to authenticated
  with check (bucket_id = 'song-staging' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "staging: own folder read" on storage.objects for select to authenticated
  using (bucket_id = 'song-staging' and (storage.foldername(name))[1] = auth.uid()::text);

-- No UPDATE/DELETE policies: staging cleanup is service-role only
-- (the delete-user function relies on being the only thing that can
-- empty a folder).
