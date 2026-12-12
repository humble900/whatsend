-- Durable AI foundation. Browser clients access these tables only through authenticated APIs.
CREATE TABLE IF NOT EXISTS public.agent_voice_settings (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
 instance_id uuid NOT NULL REFERENCES public.whatsapp_instances(id) ON DELETE CASCADE,
 ai_enabled boolean NOT NULL DEFAULT false,voice_enabled boolean NOT NULL DEFAULT true,
 system_prompt text NOT NULL DEFAULT 'You are a helpful AI assistant.',voice_id text NOT NULL DEFAULT 'alloy',
 tts_provider text NOT NULL DEFAULT 'openai',stt_provider text NOT NULL DEFAULT 'groq',response_speed text NOT NULL DEFAULT 'normal',
 dual_reply_text_and_voice boolean NOT NULL DEFAULT false,auto_transcribe_incoming_voice boolean NOT NULL DEFAULT true,
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),UNIQUE(tenant_id,instance_id));
ALTER TABLE public.agent_voice_settings ALTER COLUMN ai_enabled SET DEFAULT false;
ALTER TABLE public.agent_voice_settings ADD COLUMN IF NOT EXISTS knowledge_text text NOT NULL DEFAULT '';
ALTER TABLE public.agent_voice_settings ADD COLUMN IF NOT EXISTS activated_at timestamptz;
ALTER TABLE public.agent_voice_settings ADD COLUMN IF NOT EXISTS allowed_group_jids jsonb NOT NULL DEFAULT '[]';
ALTER TABLE public.agent_voice_settings ADD COLUMN IF NOT EXISTS voice_mode text NOT NULL DEFAULT 'adaptive';
CREATE TABLE IF NOT EXISTS public.agent_tasks (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
 instance_id uuid NOT NULL REFERENCES public.whatsapp_instances(id) ON DELETE CASCADE,remote_jid varchar(50) NOT NULL,
 task_type varchar(50) NOT NULL,prompt text NOT NULL,trigger_at timestamptz NOT NULL,cron_expression varchar(100),
 status varchar(30) NOT NULL DEFAULT 'pending',retry_count integer NOT NULL DEFAULT 0,metadata jsonb NOT NULL DEFAULT '{}',
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE public.agent_tasks ADD COLUMN IF NOT EXISTS source_id text;
CREATE UNIQUE INDEX IF NOT EXISTS agent_task_source ON public.agent_tasks(tenant_id,instance_id,remote_jid,source_id);
CREATE INDEX IF NOT EXISTS idx_agent_tasks_trigger ON public.agent_tasks(status,trigger_at);
CREATE TABLE IF NOT EXISTS public.contact_memories (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
 remote_jid varchar(50) NOT NULL,category varchar(50) NOT NULL,key varchar(100) NOT NULL,value text NOT NULL,
 confidence_score integer NOT NULL DEFAULT 100,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now(),UNIQUE(tenant_id,remote_jid,key));
CREATE TABLE IF NOT EXISTS public.pending_actions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
 instance_id uuid NOT NULL REFERENCES public.whatsapp_instances(id) ON DELETE CASCADE,remote_jid varchar(50) NOT NULL,
 action_type varchar(60) NOT NULL,summary_text text NOT NULL,payload jsonb NOT NULL,
 status varchar(30) NOT NULL DEFAULT 'waiting_approval',expires_at timestamptz NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS public.agent_activity_logs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
 instance_id uuid NOT NULL REFERENCES public.whatsapp_instances(id) ON DELETE CASCADE,remote_jid varchar(50) NOT NULL,
 event_type varchar(50) NOT NULL,summary text NOT NULL,details jsonb NOT NULL DEFAULT '{}',created_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE public.contacts ADD COLUMN IF NOT EXISTS ai_paused_until timestamptz;
CREATE TABLE IF NOT EXISTS public.agent_inbox_jobs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
 instance_id uuid NOT NULL REFERENCES public.whatsapp_instances(id) ON DELETE CASCADE,remote_jid varchar(50) NOT NULL,
 source_id text NOT NULL,context jsonb NOT NULL,status text NOT NULL DEFAULT 'pending',attempts integer NOT NULL DEFAULT 0,
 lease_until timestamptz,last_error text,created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now());
CREATE UNIQUE INDEX IF NOT EXISTS agent_inbox_source ON public.agent_inbox_jobs(tenant_id,instance_id,remote_jid,source_id);
CREATE INDEX IF NOT EXISTS agent_inbox_pending ON public.agent_inbox_jobs(status,created_at);
CREATE UNIQUE INDEX IF NOT EXISTS agent_inbox_active_conversation ON public.agent_inbox_jobs(tenant_id,instance_id,remote_jid) WHERE status='processing';
DO $$
DECLARE target text;
BEGIN
 FOREACH target IN ARRAY ARRAY['agent_voice_settings','agent_tasks','pending_actions','agent_activity_logs','agent_inbox_jobs'] LOOP
  IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname=target||'_account_tenant_fk') THEN
   EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY(instance_id,tenant_id) REFERENCES public.whatsapp_instances(id,tenant_id) ON DELETE CASCADE',target,target||'_account_tenant_fk');
  END IF;
 END LOOP;
 FOREACH target IN ARRAY ARRAY['agent_voice_settings','agent_tasks','pending_actions','contact_memories','agent_activity_logs','agent_inbox_jobs'] LOOP
  EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',target);
  EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon,authenticated',target);
 END LOOP;
END $$;
