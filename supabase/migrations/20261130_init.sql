-- MALM: начальная схема. Всё личное — доступ только владельцу записи (RLS).

-- ===== AirDrop: передача текста и файлов между устройствами =====
create table if not exists public.drops (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  kind        text not null check (kind in ('text', 'file')),
  body        text,                -- текст (для kind = 'text')
  file_path   text,                -- путь в Storage-бакете drops (для kind = 'file')
  file_name   text,
  file_size   bigint,
  mime        text,
  device      text,                -- с какого устройства отправлено
  created_at  timestamptz not null default now()
);
create index if not exists drops_user_created on public.drops (user_id, created_at desc);
alter table public.drops enable row level security;
create policy "drops: own rows" on public.drops
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));
grant select, insert, update, delete on public.drops to authenticated;

-- Realtime: новые элементы сразу появляются на других устройствах
alter publication supabase_realtime add table public.drops;

-- Приватный бакет для файлов. Файлы лежат в папке <user_id>/...
insert into storage.buckets (id, name, public, file_size_limit)
values ('drops', 'drops', false, 52428800)  -- 50 МБ
on conflict (id) do nothing;

create policy "drops bucket: own folder read" on storage.objects
  for select to authenticated
  using (bucket_id = 'drops' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "drops bucket: own folder insert" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'drops' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "drops bucket: own folder delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'drops' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- ===== Push-уведомления: подписки устройств =====
create table if not exists public.push_subscriptions (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  endpoint    text not null unique,
  p256dh      text not null,
  auth        text not null,
  device      text,
  created_at  timestamptz not null default now()
);
alter table public.push_subscriptions enable row level security;
create policy "push: own rows" on public.push_subscriptions
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));
grant select, insert, update, delete on public.push_subscriptions to authenticated;

-- ===== Тревоги: выбранные места для уведомлений =====
-- location_uid — идентификатор области/района/громады из API alerts.in.ua
create table if not exists public.alert_locations (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null default auth.uid() references auth.users(id) on delete cascade,
  location_uid  text not null,
  title         text not null,
  notify_yellow boolean not null default true,
  notify_red    boolean not null default true,
  created_at    timestamptz not null default now(),
  unique (user_id, location_uid)
);
alter table public.alert_locations enable row level security;
create policy "alert_locations: own rows" on public.alert_locations
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));
grant select, insert, update, delete on public.alert_locations to authenticated;

-- Текущее состояние тревог (пишет только серверная функция, читают все вошедшие)
create table if not exists public.alert_state (
  location_uid  text primary key,
  title         text,
  level         text check (level in ('yellow', 'red')),   -- null = отбой
  changed_at    timestamptz not null default now()
);
alter table public.alert_state enable row level security;
create policy "alert_state: read" on public.alert_state for select to authenticated using (true);
grant select on public.alert_state to authenticated;
alter publication supabase_realtime add table public.alert_state;
