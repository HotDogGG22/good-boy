-- Good Boy database: per-user progress, sentences and word requests for Claude,
-- friends, weekly leaderboard, challenges and words shared between friends.
-- Every table has row-level security. Friends only ever see a name, emoji,
-- streak and daily study counts, never each other's progress or sentences.
-- Safe to re-run.

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 30),
  emoji text not null default '🐶' check (char_length(emoji) between 1 and 8),
  invite_code text not null unique,
  coached boolean not null default false,
  streak int not null default 0 check (streak between 0 and 100000),
  streak_day date,
  best_streak int not null default 0 check (best_streak between 0 and 100000),
  learned int not null default 0 check (learned between 0 and 1000000),
  mastered int not null default 0 check (mastered between 0 and 1000000),
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create table if not exists public.progress (
  user_id uuid primary key references auth.users(id) on delete cascade,
  data jsonb not null,
  updated_at timestamptz not null default now()
);

create table if not exists public.daily (
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null,
  new_words int not null default 0 check (new_words between 0 and 1000),
  cards int not null default 0 check (cards between 0 and 20000),
  goal_met boolean not null default false,
  primary key (user_id, day)
);

create table if not exists public.sentences (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  client_id text not null check (char_length(client_id) <= 40),
  word_id text not null check (char_length(word_id) <= 120),
  term text not null check (char_length(term) <= 120),
  text text not null check (char_length(text) between 1 and 500),
  status text not null default 'new' check (status in ('new', 'checked')),
  feedback text,
  checked_at timestamptz,
  created_at timestamptz not null default now(),
  unique (user_id, client_id)
);

create table if not exists public.word_requests (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  client_id text not null check (char_length(client_id) <= 40),
  term text not null check (char_length(term) between 1 and 80),
  context text check (char_length(context) <= 500),
  status text not null default 'new' check (status in ('new', 'done')),
  reply text,
  done_at timestamptz,
  created_at timestamptz not null default now(),
  unique (user_id, client_id)
);

create table if not exists public.friendships (
  user_id uuid not null references auth.users(id) on delete cascade,
  friend_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, friend_id),
  check (user_id <> friend_id)
);

create table if not exists public.challenges (
  id bigint generated always as identity primary key,
  created_by uuid references auth.users(id) on delete set null,
  title text not null check (char_length(title) between 1 and 60),
  metric text not null check (metric in ('new_words', 'cards')),
  target int not null check (target between 1 and 10000),
  starts_on date not null,
  ends_on date not null,
  created_at timestamptz not null default now(),
  check (ends_on >= starts_on)
);

create table if not exists public.challenge_members (
  challenge_id bigint not null references public.challenges(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  primary key (challenge_id, user_id)
);

create table if not exists public.shared_words (
  id bigint generated always as identity primary key,
  from_user uuid not null references auth.users(id) on delete cascade,
  to_user uuid not null references auth.users(id) on delete cascade,
  word jsonb not null check (pg_column_size(word) < 8000),
  note text check (char_length(note) <= 200),
  received boolean not null default false,
  created_at timestamptz not null default now()
);

-- Cards Claude writes for one person (from their chats and word requests). Service key only.
create table if not exists public.personal_words (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  word jsonb not null,
  word_id text generated always as (word ->> 'id') stored,
  created_at timestamptz not null default now(),
  unique (user_id, word_id)
);

create index if not exists daily_day on public.daily (day);
create index if not exists friendships_friend on public.friendships (friend_id);
create index if not exists members_user on public.challenge_members (user_id);
create index if not exists shared_to on public.shared_words (to_user) where not received;
create index if not exists sentences_new on public.sentences (created_at) where status = 'new';
create index if not exists requests_new on public.word_requests (created_at) where status = 'new';

-- Invite codes come from the server, and only the server can mark someone as coached by Claude.
create or replace function public.profiles_guard() returns trigger
language plpgsql set search_path = public as $$
declare
  privileged boolean := current_user not in ('anon', 'authenticated');
begin
  if tg_op = 'INSERT' then
    new.invite_code := upper(substr(md5(gen_random_uuid()::text), 1, 8));
    new.created_at := now();
    if not privileged then new.coached := false; end if;
  else
    new.id := old.id;
    new.invite_code := old.invite_code;
    new.created_at := old.created_at;
    if not privileged then new.coached := old.coached; end if;
  end if;
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists profiles_guard on public.profiles;
create trigger profiles_guard before insert or update on public.profiles
  for each row execute function public.profiles_guard();

create or replace function public.is_friend(other uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from friendships where user_id = auth.uid() and friend_id = other)
$$;

create or replace function public.in_challenge(cid bigint) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from challenge_members where challenge_id = cid and user_id = auth.uid())
$$;

-- You can see a profile and daily counts if they're yours, a friend's, or someone's in a challenge with you.
create or replace function public.can_see(other uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select other = auth.uid()
    or exists (select 1 from friendships where user_id = auth.uid() and friend_id = other)
    or exists (
      select 1 from challenge_members a
      join challenge_members b on a.challenge_id = b.challenge_id
      where a.user_id = auth.uid() and b.user_id = other
    )
$$;

alter table public.profiles enable row level security;
alter table public.progress enable row level security;
alter table public.daily enable row level security;
alter table public.sentences enable row level security;
alter table public.word_requests enable row level security;
alter table public.friendships enable row level security;
alter table public.challenges enable row level security;
alter table public.challenge_members enable row level security;
alter table public.shared_words enable row level security;
alter table public.personal_words enable row level security;

drop policy if exists "profiles read" on public.profiles;
drop policy if exists "profiles insert" on public.profiles;
drop policy if exists "profiles update" on public.profiles;
create policy "profiles read" on public.profiles for select to authenticated using (public.can_see(id));
create policy "profiles insert" on public.profiles for insert to authenticated with check (id = auth.uid());
create policy "profiles update" on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

drop policy if exists "progress owner" on public.progress;
create policy "progress owner" on public.progress for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "daily owner" on public.daily;
drop policy if exists "daily read" on public.daily;
create policy "daily owner" on public.daily for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "daily read" on public.daily for select to authenticated using (public.can_see(user_id));

drop policy if exists "sentences read" on public.sentences;
drop policy if exists "sentences insert" on public.sentences;
create policy "sentences read" on public.sentences for select to authenticated using (user_id = auth.uid());
create policy "sentences insert" on public.sentences for insert to authenticated
  with check (user_id = auth.uid() and status = 'new' and feedback is null and checked_at is null);

drop policy if exists "requests read" on public.word_requests;
drop policy if exists "requests insert" on public.word_requests;
create policy "requests read" on public.word_requests for select to authenticated using (user_id = auth.uid());
create policy "requests insert" on public.word_requests for insert to authenticated
  with check (user_id = auth.uid() and status = 'new' and reply is null and done_at is null);

drop policy if exists "friendships read" on public.friendships;
create policy "friendships read" on public.friendships for select to authenticated using (user_id = auth.uid());

drop policy if exists "challenges read" on public.challenges;
create policy "challenges read" on public.challenges for select to authenticated using (public.in_challenge(id));

drop policy if exists "members read" on public.challenge_members;
create policy "members read" on public.challenge_members for select to authenticated using (public.in_challenge(challenge_id));

drop policy if exists "shared read" on public.shared_words;
drop policy if exists "shared send" on public.shared_words;
drop policy if exists "shared receive" on public.shared_words;
create policy "shared read" on public.shared_words for select to authenticated using (to_user = auth.uid() or from_user = auth.uid());
create policy "shared send" on public.shared_words for insert to authenticated
  with check (from_user = auth.uid() and public.is_friend(to_user) and received = false);
create policy "shared receive" on public.shared_words for update to authenticated using (to_user = auth.uid()) with check (to_user = auth.uid());

drop policy if exists "personal read" on public.personal_words;
create policy "personal read" on public.personal_words for select to authenticated using (user_id = auth.uid());

-- Friendship and challenge changes go through these checked functions only.
create or replace function public.add_friend(code text) returns json
language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  other public.profiles;
begin
  if me is null then raise exception 'Please sign in first'; end if;
  select * into other from profiles where invite_code = upper(trim(code));
  if other.id is null then raise exception 'No one has that code'; end if;
  if other.id = me then raise exception 'That is your own code'; end if;
  insert into friendships (user_id, friend_id) values (me, other.id), (other.id, me) on conflict do nothing;
  return json_build_object('id', other.id, 'name', other.name, 'emoji', other.emoji);
end $$;

create or replace function public.remove_friend(other uuid) returns void
language sql security definer set search_path = public as $$
  delete from friendships
  where (user_id = auth.uid() and friend_id = other) or (user_id = other and friend_id = auth.uid())
$$;

-- Challenges start on the phone's local date, if it's within a day of the server's.
create or replace function public.create_challenge(p_title text, p_metric text, p_target int, p_days int, p_friends uuid[], p_today date default null)
returns bigint
language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  cid bigint;
  f uuid;
  local_today date := case when p_today between current_date - 1 and current_date + 1 then p_today else current_date end;
begin
  if me is null then raise exception 'Please sign in first'; end if;
  if p_days not between 1 and 31 then raise exception 'Challenges last 1 to 31 days'; end if;
  if coalesce(array_length(p_friends, 1), 0) = 0 then raise exception 'Pick at least one friend'; end if;
  if array_length(p_friends, 1) > 20 then raise exception 'Up to 20 friends per challenge'; end if;
  foreach f in array p_friends loop
    if not exists (select 1 from friendships where user_id = me and friend_id = f) then
      raise exception 'You can only challenge friends';
    end if;
  end loop;
  insert into challenges (created_by, title, metric, target, starts_on, ends_on)
    values (me, p_title, p_metric, p_target, local_today, local_today + (p_days - 1))
    returning id into cid;
  insert into challenge_members (challenge_id, user_id)
    select cid, u from unnest(array_append(p_friends, me)) as u on conflict do nothing;
  return cid;
end $$;

create or replace function public.leave_challenge(cid bigint) returns void
language sql security definer set search_path = public as $$
  delete from challenge_members where challenge_id = cid and user_id = auth.uid()
$$;

create or replace function public.delete_my_account() returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Please sign in first'; end if;
  delete from auth.users where id = auth.uid();
end $$;

-- Least privilege: signed-out visitors get nothing; signed-in users only what the policies allow.
revoke all on table public.profiles, public.progress, public.daily, public.sentences, public.word_requests,
  public.friendships, public.challenges, public.challenge_members, public.shared_words, public.personal_words
  from anon, authenticated;
grant usage on schema public to authenticated, service_role;
grant all on table public.profiles, public.progress, public.daily, public.sentences, public.word_requests,
  public.friendships, public.challenges, public.challenge_members, public.shared_words, public.personal_words
  to service_role;
grant usage, select on all sequences in schema public to service_role;
grant select, insert, update on public.profiles, public.progress, public.daily to authenticated;
grant select, insert on public.sentences, public.word_requests, public.shared_words to authenticated;
grant update (received) on public.shared_words to authenticated;
grant select on public.friendships, public.challenges, public.challenge_members, public.personal_words to authenticated;

revoke all on function public.is_friend(uuid), public.in_challenge(bigint), public.can_see(uuid),
  public.add_friend(text), public.remove_friend(uuid), public.leave_challenge(bigint), public.delete_my_account(),
  public.create_challenge(text, text, int, int, uuid[], date)
  from public, anon;
grant execute on function public.is_friend(uuid), public.in_challenge(bigint), public.can_see(uuid),
  public.add_friend(text), public.remove_friend(uuid), public.leave_challenge(bigint), public.delete_my_account(),
  public.create_challenge(text, text, int, int, uuid[], date)
  to authenticated;

-- Tell the API to pick up the changes now.
notify pgrst, 'reload schema';
