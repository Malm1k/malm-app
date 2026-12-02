-- Push, напоминания и серверный «тик» (Edge Function malm-tick, вызывается pg_cron каждые 20 с).

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- Секреты сервера (ключи VAPID, секрет для cron). Политик нет → читать может только service role.
create table if not exists public.app_secrets (key text primary key, value text not null);
alter table public.app_secrets enable row level security;
revoke all on public.app_secrets from anon, authenticated;

insert into public.app_secrets (key, value)
values ('cron_secret', replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''))
on conflict (key) do nothing;

-- Публичные настройки (публичный ключ VAPID) — читают вошедшие пользователи.
create table if not exists public.app_config (key text primary key, value text not null);
alter table public.app_config enable row level security;
create policy "app_config: read" on public.app_config for select to authenticated using (true);
grant select on public.app_config to authenticated;

-- Напоминания
create table if not exists public.reminders (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title         text not null,
  note          text,
  due_at        timestamptz not null,                 -- время (текущего повтора)
  repeat        text not null default 'none'
                check (repeat in ('none', 'daily', 'weekdays', 'weekly', 'monthly', 'yearly')),
  offsets       int[] not null default '{0}',          -- за сколько минут до due_at напомнить
  nag_minutes   int check (nag_minutes is null or nag_minutes >= 1),  -- повторять, пока не отмечу
  done          boolean not null default false,
  last_fired_at timestamptz,
  next_fire_at  timestamptz,                          -- когда сервер пришлёт следующий push
  created_at    timestamptz not null default now()
);
create index if not exists reminders_next on public.reminders (next_fire_at) where not done;
create index if not exists reminders_user on public.reminders (user_id, due_at);
alter table public.reminders enable row level security;
create policy "reminders: own rows" on public.reminders for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
grant select, insert, update, delete on public.reminders to authenticated;
alter publication supabase_realtime add table public.reminders;
