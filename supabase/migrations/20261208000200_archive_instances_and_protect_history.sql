ALTER TABLE public.whatsapp_instances
  ADD COLUMN IF NOT EXISTS archived_at timestamp,
  ADD COLUMN IF NOT EXISTS archived_reason text;

ALTER TABLE public.contacts
  ALTER COLUMN instance_id DROP NOT NULL;

ALTER TABLE public.contacts
  DROP CONSTRAINT IF EXISTS contacts_instance_id_whatsapp_instances_id_fk,
  ADD CONSTRAINT contacts_instance_id_whatsapp_instances_id_fk
    FOREIGN KEY (instance_id) REFERENCES public.whatsapp_instances(id) ON DELETE SET NULL;

ALTER TABLE public.outbound_messages
  DROP CONSTRAINT IF EXISTS outbound_messages_instance_id_fkey,
  ADD CONSTRAINT outbound_messages_instance_id_fkey
    FOREIGN KEY (instance_id) REFERENCES public.whatsapp_instances(id) ON DELETE RESTRICT;

ALTER TABLE public.messages
  DROP CONSTRAINT IF EXISTS messages_instance_id_whatsapp_instances_id_fk,
  ADD CONSTRAINT messages_instance_id_whatsapp_instances_id_fk
    FOREIGN KEY (instance_id) REFERENCES public.whatsapp_instances(id) ON DELETE RESTRICT;

ALTER TABLE public.message_receipts
  DROP CONSTRAINT IF EXISTS message_receipts_instance_id_fkey,
  ADD CONSTRAINT message_receipts_instance_id_fkey
    FOREIGN KEY (instance_id) REFERENCES public.whatsapp_instances(id) ON DELETE RESTRICT;
