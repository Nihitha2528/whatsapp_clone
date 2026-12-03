-- =====================================================================
-- WhatsChat database schema (v3)
-- Safe to run on a fresh project AND on top of the previous version
-- (idempotent). Run the whole file in the Supabase SQL Editor.
-- =====================================================================
create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text not null check (username ~ '^[a-zA-Z0-9_]{3,24}$'),
  display_name text not null default 'User',
  about text default '',
  avatar_url text,
  created_at timestamptz not null default now()
);
alter table public.profiles drop constraint if exists profiles_username_key;
create unique index if not exists profiles_username_lower_uidx on public.profiles (lower(username));

-- Users created before the signup trigger existed would have no profile row (and could never sign in to the app).
insert into public.profiles (id, username, display_name)
select u.id, 'user_' || substr(replace(u.id::text, '-', ''), 1, 12), left(coalesce(nullif(btrim(u.raw_user_meta_data->>'display_name'), ''), 'User'), 48)
from auth.users u where not exists (select 1 from public.profiles p where p.id = u.id)
on conflict do nothing;

create table if not exists public.chats (
  id uuid primary key default gen_random_uuid(),
  name text,
  is_group boolean not null default false,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);
-- dm_key = "<smaller uid>:<larger uid>" guarantees exactly one direct chat per pair, even under races.
alter table public.chats add column if not exists dm_key text;
-- Allow deleting a user from the dashboard: chats they created survive, with created_by cleared.
alter table public.chats drop constraint if exists chats_created_by_fkey;
alter table public.chats add constraint chats_created_by_fkey foreign key (created_by) references auth.users(id) on delete set null;
create unique index if not exists chats_dm_key_uidx on public.chats (dm_key);

create table if not exists public.chat_members (
  chat_id uuid references public.chats(id) on delete cascade,
  user_id uuid references auth.users(id) on delete cascade,
  role text not null default 'member',
  joined_at timestamptz not null default now(),
  primary key (chat_id, user_id)
);
alter table public.chat_members drop constraint if exists chat_members_role_check;
alter table public.chat_members add constraint chat_members_role_check check (role in ('owner', 'admin', 'member'));
-- Point at profiles so the API can embed profile data in one query.
alter table public.chat_members drop constraint if exists chat_members_user_id_fkey;
alter table public.chat_members add constraint chat_members_user_id_fkey foreign key (user_id) references public.profiles(id) on delete cascade;

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  chat_id uuid not null references public.chats(id) on delete cascade,
  sender_id uuid not null references auth.users(id),
  content text not null default '',
  kind text not null default 'text',
  media_url text,            -- legacy column (expiring signed URLs). No longer written.
  media_path text,           -- storage object path; signed URLs are generated on read
  media_name text,
  media_mime text,
  media_size bigint,
  reply_to uuid references public.messages(id) on delete set null,
  edited_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz not null default now()
);
alter table public.messages add column if not exists media_path text;
alter table public.messages add column if not exists media_mime text;
alter table public.messages add column if not exists media_size bigint;
alter table public.messages add column if not exists deleted_at timestamptz;
alter table public.messages drop constraint if exists messages_sender_id_fkey;
alter table public.messages add constraint messages_sender_id_fkey foreign key (sender_id) references public.profiles(id) on delete cascade;
alter table public.messages drop constraint if exists messages_kind_check;
alter table public.messages add constraint messages_kind_check check (kind in ('text', 'image', 'file', 'audio', 'video'));
alter table public.messages drop constraint if exists messages_content_len;
alter table public.messages add constraint messages_content_len check (length(content) <= 4000);
alter table public.messages drop constraint if exists messages_not_empty;
alter table public.messages add constraint messages_not_empty
  check (deleted_at is not null or media_path is not null or media_url is not null or length(btrim(content)) > 0);

create table if not exists public.message_reactions (
  message_id uuid references public.messages(id) on delete cascade,
  user_id uuid references auth.users(id) on delete cascade,
  emoji text not null check (length(emoji) <= 16),
  primary key (message_id, user_id, emoji)
);
-- Upgrade from v2 (one reaction per user) to multiple distinct emoji per user.
alter table public.message_reactions drop constraint if exists message_reactions_pkey;
alter table public.message_reactions add primary key (message_id, user_id, emoji);

create table if not exists public.message_reads (
  message_id uuid references public.messages(id) on delete cascade,
  user_id uuid references auth.users(id) on delete cascade,
  read_at timestamptz not null default now(),
  primary key (message_id, user_id)
);

create index if not exists messages_chat_created_idx on public.messages (chat_id, created_at desc);
create index if not exists messages_reply_idx on public.messages (reply_to) where reply_to is not null;
create index if not exists members_user_idx on public.chat_members (user_id);
create index if not exists reads_user_idx on public.message_reads (user_id, message_id);
create index if not exists reactions_message_idx on public.message_reactions (message_id);

-- Backfill dm_key for direct chats created by the previous version (oldest chat per pair wins).
with pairs as (
  select cm.chat_id, least(min(cm.user_id::text), max(cm.user_id::text)) || ':' || greatest(min(cm.user_id::text), max(cm.user_id::text)) as key
  from public.chat_members cm join public.chats c on c.id = cm.chat_id
  where not c.is_group and c.dm_key is null
  group by cm.chat_id having count(*) = 2
), firsts as (
  select distinct on (p.key) p.chat_id, p.key from pairs p join public.chats c on c.id = p.chat_id
  where not exists (select 1 from public.chats x where x.dm_key = p.key)
  order by p.key, c.created_at
)
update public.chats c set dm_key = f.key from firsts f where c.id = f.chat_id;

-- ---------------------------------------------------------------------
-- Helper functions
-- ---------------------------------------------------------------------
create or replace function public.is_chat_member(cid uuid) returns boolean
language sql security definer stable set search_path = public as $$
  select exists (select 1 from public.chat_members where chat_id = cid and user_id = auth.uid())
$$;

create or replace function public.is_chat_admin(cid uuid) returns boolean
language sql security definer stable set search_path = public as $$
  select exists (select 1 from public.chat_members where chat_id = cid and user_id = auth.uid() and role in ('owner', 'admin'))
$$;

-- Safe uuid extraction from a storage object path ("<chat uuid>/<user uuid>/<file>").
create or replace function public.path_chat_member(obj_name text) returns boolean
language sql security definer stable set search_path = public as $$
  select case
    when split_part(obj_name, '/', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    then public.is_chat_member(split_part(obj_name, '/', 1)::uuid)
    else false end
$$;

-- ---------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare uname text;
begin
  uname := lower(coalesce(new.raw_user_meta_data->>'username', ''));
  -- Fall back to a generated handle if the requested one is invalid or already taken.
  if uname !~ '^[a-z0-9_]{3,24}$' or exists (select 1 from public.profiles where lower(username) = uname) then
    uname := 'user_' || substr(replace(new.id::text, '-', ''), 1, 12);
  end if;
  insert into public.profiles (id, username, display_name)
  values (new.id, uname, left(coalesce(nullif(btrim(new.raw_user_meta_data->>'display_name'), ''), uname), 48))
  on conflict (id) do nothing;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users for each row execute procedure public.handle_new_user();

create or replace function public.messages_before_update() returns trigger
language plpgsql as $$
begin
  if new.content is distinct from old.content and new.deleted_at is null then new.edited_at := now(); end if;
  return new;
end $$;
drop trigger if exists messages_before_update on public.messages;
create trigger messages_before_update before update on public.messages for each row execute procedure public.messages_before_update();

-- ---------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.chats enable row level security;
alter table public.chat_members enable row level security;
alter table public.messages enable row level security;
alter table public.message_reactions enable row level security;
alter table public.message_reads enable row level security;

-- Remove every policy from earlier versions so nothing permissive survives.
do $$ declare r record; begin
  for r in select policyname, tablename from pg_policies where schemaname = 'public'
           and tablename in ('profiles','chats','chat_members','messages','message_reactions','message_reads')
  loop execute format('drop policy if exists %I on public.%I', r.policyname, r.tablename); end loop;
end $$;

-- profiles: everyone signed in can read; only you can change your own row.
create policy profiles_select on public.profiles for select to authenticated using (true);
create policy profiles_update on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

-- chats: members read; only admins rename. Creation goes through create_group()/get_or_create_dm().
create policy chats_select on public.chats for select to authenticated using (public.is_chat_member(id));
create policy chats_update on public.chats for update to authenticated using (public.is_chat_admin(id) and is_group) with check (public.is_chat_admin(id) and is_group);

-- chat_members: members see the roster; admins add to groups; you (or an admin) can remove.
create policy members_select on public.chat_members for select to authenticated using (public.is_chat_member(chat_id));
create policy members_insert on public.chat_members for insert to authenticated
  with check (public.is_chat_admin(chat_id) and exists (select 1 from public.chats c where c.id = chat_id and c.is_group));
create policy members_delete on public.chat_members for delete to authenticated
  using (user_id = auth.uid() or (public.is_chat_admin(chat_id) and role <> 'owner'));

-- messages
create policy messages_select on public.messages for select to authenticated using (public.is_chat_member(chat_id));
create policy messages_insert on public.messages for insert to authenticated with check (sender_id = auth.uid() and public.is_chat_member(chat_id));
create policy messages_update on public.messages for update to authenticated
  using (sender_id = auth.uid() and public.is_chat_member(chat_id)) with check (sender_id = auth.uid() and public.is_chat_member(chat_id));

-- reactions / read receipts: members can SEE them (v2 only let you see your own, so receipts never showed); you write only your own.
create policy reactions_select on public.message_reactions for select to authenticated
  using (exists (select 1 from public.messages m where m.id = message_id and public.is_chat_member(m.chat_id)));
create policy reactions_insert on public.message_reactions for insert to authenticated
  with check (user_id = auth.uid() and exists (select 1 from public.messages m where m.id = message_id and public.is_chat_member(m.chat_id)));
create policy reactions_delete on public.message_reactions for delete to authenticated using (user_id = auth.uid());

create policy reads_select on public.message_reads for select to authenticated
  using (exists (select 1 from public.messages m where m.id = message_id and public.is_chat_member(m.chat_id)));
create policy reads_insert on public.message_reads for insert to authenticated
  with check (user_id = auth.uid() and exists (select 1 from public.messages m where m.id = message_id and public.is_chat_member(m.chat_id)));

-- Column-level privileges: clients may only touch the columns they are meant to.
revoke update on public.messages from authenticated, anon;
grant update (content, deleted_at) on public.messages to authenticated;
revoke update on public.chats from authenticated, anon;
grant update (name) on public.chats to authenticated;
revoke update on public.profiles from authenticated, anon;
grant update (display_name, about, avatar_url) on public.profiles to authenticated;
revoke delete on public.messages from authenticated, anon;       -- deletes are soft (deleted_at)
revoke insert on public.chats from authenticated, anon;          -- use RPCs
revoke insert, update on public.profiles from authenticated, anon;
grant update (display_name, about, avatar_url) on public.profiles to authenticated;

-- ---------------------------------------------------------------------
-- RPCs used by the API
-- ---------------------------------------------------------------------
create or replace function public.get_or_create_dm(peer uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); k text; cid uuid;
begin
  if me is null then raise exception 'Not authenticated' using errcode = 'P0001'; end if;
  if peer is null or peer = me then raise exception 'Choose someone else to chat with' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.profiles where id = peer) then raise exception 'User not found' using errcode = 'P0001'; end if;
  k := least(me::text, peer::text) || ':' || greatest(me::text, peer::text);
  select id into cid from public.chats where dm_key = k;
  if cid is null then
    insert into public.chats (is_group, created_by, dm_key) values (false, me, k) on conflict (dm_key) do nothing returning id into cid;
    if cid is null then
      select id into cid from public.chats where dm_key = k;  -- lost a race: someone created it first
    else
      insert into public.chat_members (chat_id, user_id, role) values (cid, me, 'owner'), (cid, peer, 'member');
    end if;
  end if;
  return cid;
end $$;

create or replace function public.create_group(group_name text, member_ids uuid[]) returns uuid
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); cid uuid; n text := btrim(group_name); ids uuid[];
begin
  if me is null then raise exception 'Not authenticated' using errcode = 'P0001'; end if;
  if n is null or length(n) < 1 or length(n) > 60 then raise exception 'Group name must be 1-60 characters' using errcode = 'P0001'; end if;
  select coalesce(array_agg(distinct x), '{}') into ids from unnest(member_ids) x where x <> me and exists (select 1 from public.profiles p where p.id = x);
  if cardinality(ids) < 1 then raise exception 'Select at least one other member' using errcode = 'P0001'; end if;
  if cardinality(ids) > 255 then raise exception 'Groups are limited to 256 members' using errcode = 'P0001'; end if;
  insert into public.chats (name, is_group, created_by) values (n, true, me) returning id into cid;
  insert into public.chat_members (chat_id, user_id, role) values (cid, me, 'owner');
  insert into public.chat_members (chat_id, user_id, role) select cid, x, 'member' from unnest(ids) x;
  return cid;
end $$;

-- Chat list with peer profile, last message and unread count in a single round trip. Runs as the caller (RLS applies).
create or replace function public.get_my_chats()
returns table (id uuid, name text, is_group boolean, created_by uuid, created_at timestamptz,
  peer_id uuid, peer_username text, peer_display_name text, peer_avatar_url text,
  last_id uuid, last_sender_id uuid, last_content text, last_kind text, last_deleted boolean, last_created_at timestamptz,
  unread_count bigint)
language sql stable security invoker set search_path = public as $$
  select c.id, c.name, c.is_group, c.created_by, c.created_at,
         p.id, p.username, p.display_name, p.avatar_url,
         lm.id, lm.sender_id, lm.content, lm.kind, (lm.deleted_at is not null), lm.created_at,
         coalesce(un.n, 0)
  from public.chat_members me
  join public.chats c on c.id = me.chat_id
  left join lateral (
    select pr.id, pr.username, pr.display_name, pr.avatar_url
    from public.chat_members cm join public.profiles pr on pr.id = cm.user_id
    where cm.chat_id = c.id and cm.user_id <> me.user_id and not c.is_group limit 1
  ) p on true
  left join lateral (
    select m.id, m.sender_id, m.content, m.kind, m.deleted_at, m.created_at
    from public.messages m where m.chat_id = c.id order by m.created_at desc limit 1
  ) lm on true
  left join lateral (
    select count(*) as n from public.messages m
    where m.chat_id = c.id and m.sender_id <> me.user_id and m.deleted_at is null
      and not exists (select 1 from public.message_reads r where r.message_id = m.id and r.user_id = me.user_id)
  ) un on true
  where me.user_id = auth.uid()
  order by coalesce(lm.created_at, c.created_at) desc
$$;

create or replace function public.mark_chat_read(cid uuid) returns integer
language plpgsql security invoker set search_path = public as $$
declare n integer;
begin
  insert into public.message_reads (message_id, user_id)
  select m.id, auth.uid() from public.messages m where m.chat_id = cid and m.sender_id <> auth.uid()
  on conflict do nothing;
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.search_profiles(q text, lim integer default 20)
returns setof public.profiles
language sql stable security invoker set search_path = public as $$
  with s as (select '%' || replace(replace(replace(btrim(coalesce(q, '')), '\', '\\'), '%', '\%'), '_', '\_') || '%' as pat)
  select p.* from public.profiles p, s
  where p.id <> auth.uid() and (btrim(coalesce(q, '')) = '' or p.username ilike s.pat or p.display_name ilike s.pat)
  order by p.username limit least(greatest(coalesce(lim, 20), 1), 50)
$$;

-- Self-heal: creates the caller's profile row if it is missing (e.g. account created before the schema was installed).
create or replace function public.ensure_profile() returns void
language plpgsql security definer set search_path = public, auth as $$
declare u auth.users%rowtype; uname text;
begin
  select * into u from auth.users where id = auth.uid();
  if not found then return; end if;
  uname := lower(coalesce(u.raw_user_meta_data->>'username', ''));
  if uname !~ '^[a-z0-9_]{3,24}$' or exists (select 1 from public.profiles where lower(username) = uname) then
    uname := 'user_' || substr(replace(u.id::text, '-', ''), 1, 12);
  end if;
  insert into public.profiles (id, username, display_name)
  values (u.id, uname, left(coalesce(nullif(btrim(u.raw_user_meta_data->>'display_name'), ''), uname), 48))
  on conflict (id) do nothing;
end $$;

create or replace function public.username_available(u text) returns boolean
language sql security definer stable set search_path = public as $$
  select not exists (select 1 from public.profiles where lower(username) = lower(btrim(u)))
$$;

-- Username lookup by email: server-only (service role). Never callable from the browser.
create or replace function public.recover_username(lookup_email text) returns text
language sql security definer set search_path = public, auth as $$
  select p.username from auth.users u join public.profiles p on p.id = u.id
  where lower(u.email) = lower(btrim(lookup_email)) limit 1
$$;

revoke all on function public.get_or_create_dm(uuid), public.create_group(text, uuid[]), public.get_my_chats(),
  public.mark_chat_read(uuid), public.search_profiles(text, integer), public.username_available(text), public.recover_username(text), public.ensure_profile() from public, anon, authenticated;
grant execute on function public.get_or_create_dm(uuid), public.create_group(text, uuid[]), public.get_my_chats(),
  public.mark_chat_read(uuid), public.search_profiles(text, integer), public.ensure_profile() to authenticated;
grant execute on function public.username_available(text) to anon, authenticated;
grant execute on function public.recover_username(text) to service_role;

-- ---------------------------------------------------------------------
-- Storage: private bucket, objects live at "<chat_id>/<user_id>/<file>"
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('chat-media', 'chat-media', false, 52428800, array[
  'image/jpeg','image/png','image/gif','image/webp','video/mp4','video/webm','video/quicktime',
  'audio/mpeg','audio/ogg','audio/wav','audio/webm','audio/mp4','application/pdf','text/plain','application/zip',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists media_upload on storage.objects;
drop policy if exists media_read on storage.objects;
drop policy if exists media_delete on storage.objects;
create policy media_upload on storage.objects for insert to authenticated
  with check (bucket_id = 'chat-media' and split_part(name, '/', 2) = auth.uid()::text and public.path_chat_member(name));
create policy media_read on storage.objects for select to authenticated
  using (bucket_id = 'chat-media' and public.path_chat_member(name));
create policy media_delete on storage.objects for delete to authenticated
  using (bucket_id = 'chat-media' and split_part(name, '/', 2) = auth.uid()::text);

-- ---------------------------------------------------------------------
-- Realtime
-- ---------------------------------------------------------------------
do $$ begin alter publication supabase_realtime add table public.messages; exception when duplicate_object then null; when undefined_object then null; end $$;
do $$ begin alter publication supabase_realtime add table public.chat_members; exception when duplicate_object then null; when undefined_object then null; end $$;
do $$ begin alter publication supabase_realtime add table public.message_reactions; exception when duplicate_object then null; when undefined_object then null; end $$;
do $$ begin alter publication supabase_realtime add table public.message_reads; exception when duplicate_object then null; when undefined_object then null; end $$;

-- Authorization for *private* Broadcast channels (typing indicators and call signalling).
-- Topics:  chat:<chat id>  and  call:<chat id>  -> chat members only
--          inbox:<user id> -> that user, plus anyone who shares a chat with them (call invites only; no media or SDP)
create or replace function public.topic_uuid(prefix text) returns uuid
language sql stable as $$
  select case when realtime.topic() ~* ('^' || prefix || '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
              then substr(realtime.topic(), length(prefix) + 1)::uuid end
$$;

drop policy if exists "chat broadcast read" on realtime.messages;
drop policy if exists "chat broadcast write" on realtime.messages;
drop policy if exists "inbox read" on realtime.messages;
drop policy if exists "inbox write" on realtime.messages;
create policy "chat broadcast read" on realtime.messages for select to authenticated
  using (public.is_chat_member(coalesce(public.topic_uuid('chat:'), public.topic_uuid('call:'))));
create policy "chat broadcast write" on realtime.messages for insert to authenticated
  with check (public.is_chat_member(coalesce(public.topic_uuid('chat:'), public.topic_uuid('call:'))));
create policy "inbox read" on realtime.messages for select to authenticated
  using (public.topic_uuid('inbox:') = auth.uid() or exists (
    select 1 from public.chat_members a join public.chat_members b on a.chat_id = b.chat_id
    where a.user_id = auth.uid() and b.user_id = public.topic_uuid('inbox:')));
create policy "inbox write" on realtime.messages for insert to authenticated
  with check (exists (
    select 1 from public.chat_members a join public.chat_members b on a.chat_id = b.chat_id
    where a.user_id = auth.uid() and b.user_id = public.topic_uuid('inbox:')));
