-- Side Quests backend. Paste this whole file into Supabase > SQL Editor > Run.

create extension if not exists pgcrypto;

-- ───────── tables ─────────
create table public.couples (
  id uuid primary key default gen_random_uuid(),
  code text unique not null,
  hearts int not null default 0,
  created_at timestamptz not null default now()
);

create table public.profiles (
  id uuid primary key references auth.users on delete cascade,
  name text not null default 'Player',
  couple_id uuid references public.couples on delete set null,
  role text check (role in ('giver','player')),
  share_location boolean not null default false,
  created_at timestamptz not null default now()
);

create table public.quests (
  id uuid primary key default gen_random_uuid(),
  couple_id uuid not null references public.couples on delete cascade,
  created_by uuid not null references public.profiles on delete cascade,
  title text not null check (char_length(title) between 1 and 60),
  note text default '',
  type text not null default 'misc',
  place text default '',
  lat double precision not null,
  lng double precision not null,
  hearts int not null default 2 check (hearts between 1 and 5),
  status text not null default 'open' check (status in ('open','active','review','done')),
  proof_path text,
  created_at timestamptz not null default now(),
  done_at timestamptz
);

create table public.messages (
  id uuid primary key default gen_random_uuid(),
  quest_id uuid not null references public.quests on delete cascade,
  couple_id uuid not null references public.couples on delete cascade,
  sender uuid not null references public.profiles on delete cascade,
  body text not null check (char_length(body) between 1 and 500),
  created_at timestamptz not null default now()
);

create table public.rewards (
  id uuid primary key default gen_random_uuid(),
  couple_id uuid not null references public.couples on delete cascade,
  title text not null,
  cost int not null check (cost > 0),
  created_at timestamptz not null default now()
);

create table public.redemptions (
  id uuid primary key default gen_random_uuid(),
  couple_id uuid not null references public.couples on delete cascade,
  title text not null,
  cost int not null,
  created_at timestamptz not null default now()
);

create table public.locations (
  user_id uuid primary key references public.profiles on delete cascade,
  couple_id uuid not null references public.couples on delete cascade,
  lat double precision not null,
  lng double precision not null,
  updated_at timestamptz not null default now()
);

-- ───────── helpers ─────────
create or replace function public.my_couple() returns uuid
language sql stable security definer set search_path = public as $$
  select couple_id from profiles where id = auth.uid()
$$;

create or replace function public.my_role() returns text
language sql stable security definer set search_path = public as $$
  select role from profiles where id = auth.uid()
$$;

-- new user -> profile
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into profiles (id, name) values (new.id, coalesce(new.raw_user_meta_data->>'name', 'Player'));
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ───────── pairing ─────────
create or replace function public.create_couple(p_role text) returns text
language plpgsql security definer set search_path = public as $$
declare c uuid; k text;
begin
  if p_role not in ('giver','player') then raise exception 'bad role'; end if;
  k := upper(substr(md5(random()::text), 1, 6));
  insert into couples (code) values (k) returning id into c;
  perform set_config('sq.pairing', '1', true);
  update profiles set couple_id = c, role = p_role where id = auth.uid();
  insert into rewards (couple_id, title, cost) values
    (c, 'I pick the movie', 4), (c, '10-minute back massage', 8),
    (c, 'Skip dishes for a night', 6), (c, 'Dinner date, my choice', 15);
  return k;
end $$;

create or replace function public.join_couple(p_code text) returns void
language plpgsql security definer set search_path = public as $$
declare c uuid; other text; n int;
begin
  select id into c from couples where code = upper(trim(p_code));
  if c is null then raise exception 'Invite code not found'; end if;
  select count(*) into n from profiles where couple_id = c;
  if n >= 2 then raise exception 'This couple is already full'; end if;
  select role into other from profiles where couple_id = c limit 1;
  perform set_config('sq.pairing', '1', true);
  update profiles set couple_id = c,
    role = case when other = 'giver' then 'player' else 'giver' end
  where id = auth.uid();
end $$;

-- ───────── game rules (server-side, so no cheating lol) ─────────
create or replace function public.approve_quest(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare q quests;
begin
  select * into q from quests where id = p_id and couple_id = my_couple();
  if q is null then raise exception 'Quest not found'; end if;
  if my_role() <> 'giver' then raise exception 'Only the quest giver can approve'; end if;
  if q.status = 'done' then return; end if;
  perform set_config('sq.approving', '1', true);
  update quests set status = 'done', done_at = now() where id = p_id;
  update couples set hearts = hearts + q.hearts where id = q.couple_id;
end $$;

create or replace function public.redeem_reward(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare r rewards; h int;
begin
  select * into r from rewards where id = p_id and couple_id = my_couple();
  if r is null then raise exception 'Reward not found'; end if;
  select hearts into h from couples where id = r.couple_id for update;
  if h < r.cost then raise exception 'Not enough hearts'; end if;
  update couples set hearts = hearts - r.cost where id = r.couple_id;
  insert into redemptions (couple_id, title, cost) values (r.couple_id, r.title, r.cost);
end $$;

-- player can move quests open->active->review (and back), never to done
create or replace function public.guard_quest() returns trigger
language plpgsql as $$
begin
  -- 'done' is only reachable through approve_quest, which sets this flag
  if new.status = 'done' and old.status <> 'done'
     and coalesce(current_setting('sq.approving', true), '') <> '1' then
    raise exception 'Only the quest giver can approve a quest';
  end if;
  -- the player may only move the status and attach proof
  if my_role() = 'player' then
    new.title := old.title; new.note := old.note; new.hearts := old.hearts;
    new.lat := old.lat; new.lng := old.lng; new.place := old.place; new.type := old.type;
  end if;
  return new;
end $$;
create trigger quests_guard before update on public.quests
  for each row execute function public.guard_quest();

-- couple and role only change through create_couple / join_couple
create or replace function public.guard_profile() returns trigger
language plpgsql as $$
begin
  if coalesce(current_setting('sq.pairing', true), '') <> '1' then
    new.couple_id := old.couple_id; new.role := old.role;
  end if;
  return new;
end $$;
create trigger profiles_guard before update on public.profiles
  for each row execute function public.guard_profile();

-- ───────── row level security ─────────
alter table couples enable row level security;
alter table profiles enable row level security;
alter table quests enable row level security;
alter table messages enable row level security;
alter table rewards enable row level security;
alter table redemptions enable row level security;
alter table locations enable row level security;

create policy "see own couple" on couples for select using (id = my_couple());

create policy "see self and partner" on profiles for select
  using (id = auth.uid() or couple_id = my_couple());
create policy "edit self" on profiles for update using (id = auth.uid())
  with check (id = auth.uid());

create policy "couple quests read" on quests for select using (couple_id = my_couple());
create policy "giver posts quests" on quests for insert
  with check (couple_id = my_couple() and created_by = auth.uid() and my_role() = 'giver');
create policy "couple updates quests" on quests for update using (couple_id = my_couple());
create policy "giver deletes quests" on quests for delete using (couple_id = my_couple() and my_role() = 'giver');

create policy "couple chat read" on messages for select using (couple_id = my_couple());
create policy "couple chat send" on messages for insert
  with check (couple_id = my_couple() and sender = auth.uid());

create policy "rewards read" on rewards for select using (couple_id = my_couple());
create policy "giver adds rewards" on rewards for insert with check (couple_id = my_couple() and my_role() = 'giver');
create policy "giver removes rewards" on rewards for delete using (couple_id = my_couple() and my_role() = 'giver');

create policy "redemptions read" on redemptions for select using (couple_id = my_couple());

-- a location row is only visible to the partner while its owner has sharing on
create policy "own location" on locations for all using (user_id = auth.uid())
  with check (user_id = auth.uid() and couple_id = my_couple());
create policy "partner location if shared" on locations for select
  using (couple_id = my_couple()
         and exists (select 1 from profiles p where p.id = user_id and p.share_location));

-- ───────── realtime ─────────
alter publication supabase_realtime add table couples, profiles, quests, messages, rewards, redemptions, locations;

-- ───────── photo proof storage ─────────
insert into storage.buckets (id, name, public) values ('proofs', 'proofs', false)
  on conflict (id) do nothing;
create policy "couple proofs read" on storage.objects for select
  using (bucket_id = 'proofs' and (storage.foldername(name))[1] = my_couple()::text);
create policy "couple proofs upload" on storage.objects for insert
  with check (bucket_id = 'proofs' and (storage.foldername(name))[1] = my_couple()::text);
