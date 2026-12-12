alter table public.whatsapp_groups add column discovery_id uuid;
create table public.whatsapp_group_sync (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  instance_id uuid not null,
  discovery_id uuid not null,
  synced_at timestamp not null default now(),
  group_count integer not null check(group_count >= 0),
  primary key(tenant_id,instance_id),
  foreign key(instance_id,tenant_id) references public.whatsapp_instances(id,tenant_id) on delete cascade
);
create index whatsapp_groups_directory on public.whatsapp_groups(tenant_id,instance_id,discovery_id,name,remote_jid);
alter table public.whatsapp_group_sync enable row level security;
revoke all on public.whatsapp_group_sync from anon,authenticated;
