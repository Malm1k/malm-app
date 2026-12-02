-- Крипта: избранные монеты и утренняя сводка (push в выбранный час по Киеву)
create table if not exists public.crypto_prefs (
  user_id        uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  favorites      text[] not null default '{}',     -- id монет CoinGecko
  digest_enabled boolean not null default false,
  digest_hour    int not null default 9 check (digest_hour between 0 and 23),
  last_digest    date
);
alter table public.crypto_prefs enable row level security;
create policy "crypto_prefs: own row" on public.crypto_prefs for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
grant select, insert, update, delete on public.crypto_prefs to authenticated;
grant select, insert, update, delete on public.crypto_prefs to service_role;
