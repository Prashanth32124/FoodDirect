-- =============================================================================
-- Food Direct — Performance Indexes for Auth & Admin Invite Lookups
-- Idempotent migration (safe to re-run).
-- =============================================================================

CREATE INDEX IF NOT EXISTS idx_users_email_exact
  ON public.users (email)
  WHERE email IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_admin_invites_email_pending
  ON public.admin_invites (email)
  WHERE status = 'PENDING';
