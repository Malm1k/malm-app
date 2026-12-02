-- Очередь отложенных push (например, тест для Apple Watch). Обрабатывает malm-tick.
create table if not exists public.push_queue (
  id        uuid primary key default gen_random_uuid(),
  user_id   uuid not null default auth.uid() references auth.users(id) on delete cascade,
  payload   jsonb not null,
  send_at   timestamptz not null default now()
);
alter table public.push_queue enable row level security;
create policy "push_queue: insert own" on public.push_queue for insert to authenticated
  with check (user_id = (select auth.uid()));
grant insert on public.push_queue to authenticated;
grant select, insert, update, delete on public.push_queue to service_role;
