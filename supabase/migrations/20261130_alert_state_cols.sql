-- Тип места и область-родитель для alert_state (для раскраски карты по областям)
alter table public.alert_state add column if not exists location_type text;
alter table public.alert_state add column if not exists oblast_uid text;
