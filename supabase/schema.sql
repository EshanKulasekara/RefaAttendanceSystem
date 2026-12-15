create table if not exists public.attendance (
  qr_id text primary key check (length(qr_id) > 0),
  checked_in_at timestamptz not null default now()
);

alter table public.attendance enable row level security;

revoke all on table public.attendance from public, anon, authenticated;
grant all on table public.attendance to service_role;
