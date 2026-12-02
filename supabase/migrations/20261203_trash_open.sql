-- v0.9.0: корзина для задач и напоминаний + MalmDrop Open (публичная комната без регистрации)

-- Корзина: удалённое помечается deleted_at, через 7 дней malm-tick удаляет навсегда
alter table public.tasks add column if not exists deleted_at timestamptz;
alter table public.reminders add column if not exists deleted_at timestamptz;

-- MalmDrop Open: комната владельца, доступ по секретной ссылке (токену).
-- Гости работают только через Edge Function open-drop (service_role), прямого доступа у них нет.
create table if not exists public.open_rooms (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  token text not null unique,
  created_at timestamptz not null default now()
);
create unique index if not exists open_rooms_user on public.open_rooms (user_id);
alter table public.open_rooms enable row level security;
drop policy if exists "own rooms" on public.open_rooms;
create policy "own rooms" on public.open_rooms for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
grant select, insert, update, delete on public.open_rooms to authenticated, service_role;

create table if not exists public.open_items (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.open_rooms on delete cascade,
  kind text not null check (kind in ('text', 'file')),
  body text,
  file_name text,
  file_path text,
  file_size bigint,
  mime text,
  sender text,
  created_at timestamptz not null default now()
);
create index if not exists open_items_room on public.open_items (room_id, created_at desc);
alter table public.open_items enable row level security;
-- клиентских политик нет: только service_role (Edge Function)
grant select, insert, update, delete on public.open_items to service_role;

-- Приватный бакет для файлов комнаты (лимит 50 МБ на файл)
insert into storage.buckets (id, name, public, file_size_limit)
values ('open-drops', 'open-drops', false, 52428800)
on conflict (id) do nothing;

-- v0.9.1: начало тревоги (started_at из alerts.in.ua) — для точной длительности; файлы в Open частями
alter table public.alert_state add column if not exists started_at timestamptz;
alter table public.open_items add column if not exists chunks int not null default 1;
grant insert, update on public.app_config to service_role;
