-- =============================================================================
-- Food Direct — Migration 013: Google Auth & Zero-Cost Reverse WhatsApp Phone Verification
-- =============================================================================

-- 1. Track phone verification state on public.users
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS phone_verified BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS phone_verified_at TIMESTAMPTZ NULL;

-- Backfill existing active partner/admin and phone-authenticated users so
-- existing pilot & test accounts are never locked out.
UPDATE public.users
SET phone_verified = true,
    phone_verified_at = COALESCE(phone_verified_at, created_at, now())
WHERE phone_verified = false
  AND (
    role IN ('driver', 'merchant', 'admin')
    OR phone ~ '^\+?[0-9]{10,15}$'
  );

-- 2. One-time inbound WhatsApp verification challenges
CREATE TABLE IF NOT EXISTS public.phone_verification_challenges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  code TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'verified', 'expired', 'conflict')),
  error_message TEXT NULL,
  verified_phone TEXT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_phone_verification_challenges_user_status_exp
  ON public.phone_verification_challenges(user_id, status, expires_at DESC);

ALTER TABLE public.phone_verification_challenges ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "phone_verification_challenges_select_own"
  ON public.phone_verification_challenges;
CREATE POLICY "phone_verification_challenges_select_own"
  ON public.phone_verification_challenges FOR SELECT
  TO authenticated
  USING (user_id = (select auth.uid()));
