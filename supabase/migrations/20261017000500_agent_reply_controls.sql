ALTER TABLE public.agent_voice_settings ADD COLUMN IF NOT EXISTS direct_replies_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE public.agent_voice_settings ADD COLUMN IF NOT EXISTS daily_reply_limit integer NOT NULL DEFAULT 200 CHECK (daily_reply_limit BETWEEN 1 AND 10000);
