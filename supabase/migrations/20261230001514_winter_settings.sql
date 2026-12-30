-- Keep the visual setting and its audit metadata independent of the system prompt.
create table if not exists public.winter_settings (
  id boolean primary key default true check (id),
  enabled boolean not null default false,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);

alter table public.winter_settings enable row level security;
revoke all on public.winter_settings from public, anon, authenticated, service_role;
grant select, update on public.winter_settings to service_role;

insert into public.winter_settings (id) values (true) on conflict (id) do nothing;
