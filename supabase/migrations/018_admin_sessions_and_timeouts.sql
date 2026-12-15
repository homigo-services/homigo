-- Migration 018: Admin sessions + worker last_activity for idle/absolute timeout.
-- MANUAL EXECUTION ONLY — do not auto-apply to production.
-- Depends on: 016_worker_platform.sql, 017_worker_auth_and_payments.sql

-- ---------------------------------------------------------------------------
-- 1. Worker session last_activity (idle timeout source of truth)
-- ---------------------------------------------------------------------------
ALTER TABLE public.worker_sessions
  ADD COLUMN IF NOT EXISTS last_activity_at TIMESTAMPTZ;

UPDATE public.worker_sessions
SET last_activity_at = COALESCE(last_seen_at, created_at, now())
WHERE last_activity_at IS NULL;

-- ---------------------------------------------------------------------------
-- 2. Admin sessions overlay on top of Supabase Auth
--    Login still uses supabase.auth.signInWithPassword.
--    These rows enforce idle + absolute timeout and server-side revoke.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.admin_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL,
  token_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'admin',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_activity_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  CONSTRAINT admin_sessions_role_valid CHECK (role = 'admin')
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_admin_sessions_token_hash
  ON public.admin_sessions (token_hash);

CREATE INDEX IF NOT EXISTS idx_admin_sessions_user_id
  ON public.admin_sessions (user_id);

CREATE INDEX IF NOT EXISTS idx_admin_sessions_expires_at
  ON public.admin_sessions (expires_at)
  WHERE revoked_at IS NULL;

COMMENT ON TABLE public.admin_sessions IS
  'Homigo admin application sessions. Raw tokens are never stored — only SHA-256 hashes.';

ALTER TABLE public.admin_sessions ENABLE ROW LEVEL SECURITY;
