-- Server-owned tenant/account group cache. No direct client access.
create unique index wa_instances_id_tenant on public.whatsapp_instances(id,tenant_id);
create table public.whatsapp_groups (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  instance_id uuid not null references public.whatsapp_instances(id) on delete cascade,
  remote_jid varchar(50) not null check (remote_jid ~ '^[0-9]+(-[0-9]+)?@g\.us$'),
  name varchar(255) not null,
  announcement_only boolean not null default false,
  member_count integer check (member_count >= 0),
  members jsonb not null default '[]'::jsonb check (jsonb_typeof(members) = 'array'),
  synced_at timestamp not null default now(),
  constraint whatsapp_groups_account_tenant_fk foreign key(instance_id,tenant_id) references public.whatsapp_instances(id,tenant_id) on delete cascade
);
create unique index whatsapp_groups_account_jid on public.whatsapp_groups(tenant_id,instance_id,remote_jid);
alter table public.whatsapp_groups enable row level security;
revoke all on public.whatsapp_groups from anon, authenticated;
