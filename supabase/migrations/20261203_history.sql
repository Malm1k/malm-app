-- v0.9.7: журнал тревог (повтор карты за сутки, история моих зон за 3 дня). Храним 4 дня.
create table if not exists public.alert_history (
  id bigserial primary key,
  key text not null,
  location_uid text,
  title text,
  location_type text,
  oblast_uid text,
  level text not null,
  threats text[] not null default '{}',
  started_at timestamptz not null,
  ended_at timestamptz,
  unique (key, started_at)
);
create index if not exists alert_history_open on public.alert_history (key) where ended_at is null;
create index if not exists alert_history_time on public.alert_history (started_at, ended_at);
alter table public.alert_history enable row level security;
drop policy if exists "alert_history: read" on public.alert_history;
create policy "alert_history: read" on public.alert_history for select to authenticated using (true);
grant select on public.alert_history to authenticated;
grant select, insert, update, delete on public.alert_history to service_role;
grant usage, select on sequence public.alert_history_id_seq to service_role;
