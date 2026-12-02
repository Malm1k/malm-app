-- Тревоги v2: ключ места, угрозы, подписка на районы/громады с «родителями»
alter table public.alert_state add column if not exists key text;
alter table public.alert_state add column if not exists threats text[] not null default '{}';
alter table public.alert_locations add column if not exists parents text[] not null default '{}';
