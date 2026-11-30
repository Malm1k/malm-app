-- MalmDrop: большие файлы режутся на части по 45 МБ (лимит бесплатного Supabase — 50 МБ на объект).
-- Части лежат как <file_path>.part0, .part1, ...; chunks = количество частей (1 = обычный файл без суффикса).
alter table public.drops add column if not exists chunks int not null default 1;

-- Задачи (главный экран)
create table if not exists public.tasks (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title        text not null,
  description  text,
  done         boolean not null default false,
  done_at      timestamptz,
  created_at   timestamptz not null default now()
);
create index if not exists tasks_user_created on public.tasks (user_id, created_at desc);
alter table public.tasks enable row level security;
create policy "tasks: own rows" on public.tasks for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
grant select, insert, update, delete on public.tasks to authenticated;
alter publication supabase_realtime add table public.tasks;
