-- v0.9.5: личная ссылка для команды Siri «Статус тревоги» (malm-tick?siri=ТОКЕН)
create table if not exists public.siri_tokens (
  user_id uuid primary key default auth.uid() references auth.users on delete cascade,
  token text not null unique,
  created_at timestamptz not null default now()
);
alter table public.siri_tokens enable row level security;
drop policy if exists "own siri token" on public.siri_tokens;
create policy "own siri token" on public.siri_tokens for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
grant select, insert, update, delete on public.siri_tokens to authenticated, service_role;
