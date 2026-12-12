ALTER TABLE public.whatsapp_instances
  ADD COLUMN IF NOT EXISTS status_reason text,
  ADD COLUMN IF NOT EXISTS status_updated_at timestamp,
  ADD COLUMN IF NOT EXISTS restricted_until timestamp,
  ADD COLUMN IF NOT EXISTS connected_at timestamp,
  ADD COLUMN IF NOT EXISTS warmup_enabled boolean NOT NULL DEFAULT true;

UPDATE public.whatsapp_instances
SET connected_at = COALESCE(connected_at, created_at)
WHERE status = 'connected' AND connected_at IS NULL;
