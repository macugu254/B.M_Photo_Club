-- =====================================================================
-- BM Photo Club: Supabase database setup
-- Run this whole file once in Supabase: SQL Editor -> New query -> Run.
-- It is safe to run again; it only creates what is missing.
-- =====================================================================

create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------------
-- 1. Profiles: one row per signed-in person (name comes from Google)
-- ---------------------------------------------------------------------
create table if not exists public.profiles (
  id           uuid primary key references auth.users (id) on delete cascade,
  display_name text not null default 'A member',
  is_admin     boolean not null default false,
  created_at   timestamptz not null default now()
);

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, display_name)
  values (
    new.id,
    left(coalesce(
      nullif(new.raw_user_meta_data ->> 'full_name', ''),
      nullif(new.raw_user_meta_data ->> 'name', ''),
      split_part(new.email, '@', 1),
      'A member'
    ), 60)
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select is_admin from public.profiles where id = auth.uid()), false);
$$;

-- ---------------------------------------------------------------------
-- 2. Photos
-- ---------------------------------------------------------------------
create table if not exists public.photos (
  id          uuid primary key default gen_random_uuid(),
  seq         bigint generated always as identity,
  user_id     uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  image_path  text not null,
  thumb_path  text not null,
  caption     text not null default '' check (char_length(caption) <= 80),
  line        text not null check (char_length(trim(line)) between 1 and 150),
  who         text not null check (char_length(trim(who)) between 1 and 60),
  source      text not null default '' check (char_length(source) <= 80),
  note_count  int not null default 0,
  created_at  timestamptz not null default now()
);
create index if not exists photos_created_idx on public.photos (created_at desc);

-- ---------------------------------------------------------------------
-- 3. Notes on the back of photos
-- ---------------------------------------------------------------------
create table if not exists public.notes (
  id          uuid primary key default gen_random_uuid(),
  photo_id    uuid not null references public.photos (id) on delete cascade,
  user_id     uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  body        text not null check (char_length(trim(body)) between 1 and 280),
  created_at  timestamptz not null default now()
);
create index if not exists notes_photo_idx on public.notes (photo_id, created_at);

-- At most 8 notes per photo (change the 8 below and run this file again to adjust)
create or replace function public.enforce_notes_per_photo()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  n int;
begin
  perform 1 from public.photos where id = new.photo_id for update; -- one writer at a time per photo
  select count(*) into n from public.notes where photo_id = new.photo_id;
  if n >= 8 then
    raise exception 'photo_note_limit' using hint = 'This photo already has 8 notes.';
  end if;
  return new;
end;
$$;

drop trigger if exists notes_per_photo_limit on public.notes;
create trigger notes_per_photo_limit before insert on public.notes
  for each row execute function public.enforce_notes_per_photo();

-- Keep each photo's note count up to date (shown as "Read 3 notes")
create or replace function public.update_note_count()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    update public.photos set note_count = note_count + 1 where id = new.photo_id;
  elsif tg_op = 'DELETE' then
    update public.photos set note_count = greatest(note_count - 1, 0) where id = old.photo_id;
  end if;
  return null;
end;
$$;

drop trigger if exists notes_count on public.notes;
create trigger notes_count after insert or delete on public.notes
  for each row execute function public.update_note_count();

-- Visitors may only set these columns when adding a photo (note_count stays system-managed)
revoke insert, update on public.photos from anon, authenticated;
grant insert (image_path, thumb_path, caption, line, who, source) on public.photos to authenticated;
revoke insert, update on public.notes from anon, authenticated;
grant insert (photo_id, body) on public.notes to authenticated;
revoke insert, update, delete on public.profiles from anon, authenticated;

-- ---------------------------------------------------------------------
-- 4. Daily limits, so nobody can fill the free storage
--    (20 photos and 100 notes per person per day; change if you like)
-- ---------------------------------------------------------------------
create or replace function public.enforce_daily_limits()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  n int;
begin
  if tg_table_name = 'photos' then
    select count(*) into n from public.photos
      where user_id = new.user_id and created_at > now() - interval '1 day';
    if n >= 20 then
      raise exception 'daily_photo_limit' using hint = 'You can add up to 20 photos a day.';
    end if;
  else
    select count(*) into n from public.notes
      where user_id = new.user_id and created_at > now() - interval '1 day';
    if n >= 100 then
      raise exception 'daily_note_limit' using hint = 'You can add up to 100 notes a day.';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists photos_daily_limit on public.photos;
create trigger photos_daily_limit before insert on public.photos
  for each row execute function public.enforce_daily_limits();

drop trigger if exists notes_daily_limit on public.notes;
create trigger notes_daily_limit before insert on public.notes
  for each row execute function public.enforce_daily_limits();

-- ---------------------------------------------------------------------
-- 5. Security rules (Row Level Security)
-- ---------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.photos   enable row level security;
alter table public.notes    enable row level security;

drop policy if exists "Anyone can read profiles" on public.profiles;
create policy "Anyone can read profiles" on public.profiles
  for select to anon, authenticated using (true);

drop policy if exists "Anyone can view photos" on public.photos;
create policy "Anyone can view photos" on public.photos
  for select to anon, authenticated using (true);

drop policy if exists "Signed-in people add their own photos" on public.photos;
create policy "Signed-in people add their own photos" on public.photos
  for insert to authenticated
  with check (user_id = auth.uid() and image_path like auth.uid()::text || '/%' and thumb_path like auth.uid()::text || '/%');
-- No delete policy on purpose: photos are removed only through remove_photo(), which checks the password.

drop policy if exists "Anyone can read notes" on public.notes;
create policy "Anyone can read notes" on public.notes
  for select to anon, authenticated using (true);

drop policy if exists "Signed-in people add their own notes" on public.notes;
create policy "Signed-in people add their own notes" on public.notes
  for insert to authenticated with check (user_id = auth.uid());

drop policy if exists "Writers and admins delete notes" on public.notes;
create policy "Writers and admins delete notes" on public.notes
  for delete to authenticated using (user_id = auth.uid() or public.is_admin());

-- ---------------------------------------------------------------------
-- 6. Removal password (stored only as a scrambled hash; nobody can read it)
-- ---------------------------------------------------------------------
create table if not exists public.app_settings (
  key   text primary key,
  value text not null
);
alter table public.app_settings enable row level security;
-- No policies: the website can never read this table. Only remove_photo() uses it.

create or replace function public.remove_photo(p_photo_id uuid, p_password text)
returns table (image_path text, thumb_path text)
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  stored text;
  owner  uuid;
begin
  if auth.uid() is null then
    raise exception 'not_signed_in';
  end if;

  select value into stored from public.app_settings where key = 'remove_password';
  if stored is null or crypt(coalesce(p_password, ''), stored) <> stored then
    raise exception 'wrong_password';
  end if;

  select p.user_id into owner from public.photos p where p.id = p_photo_id;
  if owner is null then
    raise exception 'not_found';
  end if;
  if owner <> auth.uid() and not public.is_admin() then
    raise exception 'not_allowed';
  end if;

  return query
    delete from public.photos p where p.id = p_photo_id
    returning p.image_path, p.thumb_path;
end;
$$;

revoke all on function public.remove_photo(uuid, text) from public, anon;
grant execute on function public.remove_photo(uuid, text) to authenticated;

-- ---------------------------------------------------------------------
-- 7. Photo storage bucket (public to view, 5 MB per file, images only)
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('photos', 'photos', true, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Signed-in people upload into their own folder" on storage.objects;
create policy "Signed-in people upload into their own folder" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'photos' and (storage.foldername(name))[1] = auth.uid()::text);

-- Deleting through Supabase Storage also needs permission to "see" the file record.
-- (Anyone can still view photos through their public links.)
drop policy if exists "Owners and admins see their file records" on storage.objects;
create policy "Owners and admins see their file records" on storage.objects
  for select to authenticated
  using (bucket_id = 'photos' and ((storage.foldername(name))[1] = auth.uid()::text or public.is_admin()));

-- A file can only be deleted once its photo is gone (that is, after the password check),
-- or if its upload never became a photo.
drop policy if exists "Delete files no photo uses" on storage.objects;
create policy "Delete files no photo uses" on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'photos'
    and ((storage.foldername(name))[1] = auth.uid()::text or public.is_admin())
    and not exists (
      select 1 from public.photos p where p.image_path = storage.objects.name or p.thumb_path = storage.objects.name
    )
  );

-- =====================================================================
-- Done. Next, follow the guide to set the removal password and make
-- yourself an admin (two short statements, run separately).
-- =====================================================================
