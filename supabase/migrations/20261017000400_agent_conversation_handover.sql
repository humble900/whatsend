CREATE TABLE IF NOT EXISTS public.agent_conversation_state (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
 instance_id uuid NOT NULL,remote_jid varchar(50) NOT NULL,paused_until timestamptz,updated_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT agent_conversation_account_tenant_fk FOREIGN KEY(instance_id,tenant_id) REFERENCES public.whatsapp_instances(id,tenant_id) ON DELETE CASCADE);
CREATE UNIQUE INDEX IF NOT EXISTS agent_conversation_scope ON public.agent_conversation_state(tenant_id,instance_id,remote_jid);
ALTER TABLE public.agent_conversation_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.agent_conversation_state FROM anon,authenticated;
INSERT INTO public.agent_conversation_state(tenant_id,instance_id,remote_jid,paused_until)
 SELECT c.tenant_id,c.instance_id,c.remote_jid,c.ai_paused_until FROM public.contacts c JOIN public.whatsapp_instances w ON w.id=c.instance_id AND w.tenant_id=c.tenant_id WHERE c.ai_paused_until>now()
 ON CONFLICT(tenant_id,instance_id,remote_jid) DO NOTHING;
