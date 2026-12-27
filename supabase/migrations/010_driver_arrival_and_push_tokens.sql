-- =============================================================================
-- Food Direct — Migration 010: Driver Arrival Timestamp & User Push Tokens
-- 1. Add nullable driver_arrived_at column on public.orders (existing 10-state
--    orders.status CHECK constraint is intentionally NOT altered).
-- 2. Create public.user_push_tokens with RLS allowing authenticated users to
--    manage their own tokens (matching by auth.uid() or canonical 10-digit phone).
-- =============================================================================

-- 1. Nullable arrival timestamp on orders
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS driver_arrived_at TIMESTAMPTZ NULL;

-- 2. User Expo push tokens table
CREATE TABLE IF NOT EXISTS public.user_push_tokens (
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  expo_push_token TEXT NOT NULL CHECK (btrim(expo_push_token) <> ''),
  platform TEXT NOT NULL DEFAULT 'android' CHECK (platform IN ('android', 'ios', 'web')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, expo_push_token)
);

CREATE INDEX IF NOT EXISTS idx_user_push_tokens_user_id
  ON public.user_push_tokens(user_id);

DROP TRIGGER IF EXISTS trg_user_push_tokens_updated_at ON public.user_push_tokens;
CREATE TRIGGER trg_user_push_tokens_updated_at
  BEFORE UPDATE ON public.user_push_tokens
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.user_push_tokens ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "user_push_tokens_select_own" ON public.user_push_tokens;
CREATE POLICY "user_push_tokens_select_own"
  ON public.user_push_tokens
  FOR SELECT
  TO authenticated
  USING (
    user_id = (select auth.uid())
    OR EXISTS (
      SELECT 1
      FROM public.users u
      WHERE u.id = user_push_tokens.user_id
        AND u.is_active = true
        AND NULLIF(regexp_replace(COALESCE((select auth.jwt()) ->> 'phone', ''), '\D', '', 'g'), '') IS NOT NULL
        AND RIGHT(regexp_replace(COALESCE(u.phone, ''), '\D', '', 'g'), 10)
            = RIGHT(regexp_replace(COALESCE((select auth.jwt()) ->> 'phone', ''), '\D', '', 'g'), 10)
    )
  );

DROP POLICY IF EXISTS "user_push_tokens_insert_own" ON public.user_push_tokens;
CREATE POLICY "user_push_tokens_insert_own"
  ON public.user_push_tokens
  FOR INSERT
  TO authenticated
  WITH CHECK (
    user_id = (select auth.uid())
    OR EXISTS (
      SELECT 1
      FROM public.users u
      WHERE u.id = user_push_tokens.user_id
        AND u.is_active = true
        AND NULLIF(regexp_replace(COALESCE((select auth.jwt()) ->> 'phone', ''), '\D', '', 'g'), '') IS NOT NULL
        AND RIGHT(regexp_replace(COALESCE(u.phone, ''), '\D', '', 'g'), 10)
            = RIGHT(regexp_replace(COALESCE((select auth.jwt()) ->> 'phone', ''), '\D', '', 'g'), 10)
    )
  );

DROP POLICY IF EXISTS "user_push_tokens_update_own" ON public.user_push_tokens;
CREATE POLICY "user_push_tokens_update_own"
  ON public.user_push_tokens
  FOR UPDATE
  TO authenticated
  USING (
    user_id = (select auth.uid())
    OR EXISTS (
      SELECT 1
      FROM public.users u
      WHERE u.id = user_push_tokens.user_id
        AND u.is_active = true
        AND NULLIF(regexp_replace(COALESCE((select auth.jwt()) ->> 'phone', ''), '\D', '', 'g'), '') IS NOT NULL
        AND RIGHT(regexp_replace(COALESCE(u.phone, ''), '\D', '', 'g'), 10)
            = RIGHT(regexp_replace(COALESCE((select auth.jwt()) ->> 'phone', ''), '\D', '', 'g'), 10)
    )
  )
  WITH CHECK (
    user_id = (select auth.uid())
    OR EXISTS (
      SELECT 1
      FROM public.users u
      WHERE u.id = user_push_tokens.user_id
        AND u.is_active = true
        AND NULLIF(regexp_replace(COALESCE((select auth.jwt()) ->> 'phone', ''), '\D', '', 'g'), '') IS NOT NULL
        AND RIGHT(regexp_replace(COALESCE(u.phone, ''), '\D', '', 'g'), 10)
            = RIGHT(regexp_replace(COALESCE((select auth.jwt()) ->> 'phone', ''), '\D', '', 'g'), 10)
    )
  );

DROP POLICY IF EXISTS "user_push_tokens_delete_own" ON public.user_push_tokens;
CREATE POLICY "user_push_tokens_delete_own"
  ON public.user_push_tokens
  FOR DELETE
  TO authenticated
  USING (
    user_id = (select auth.uid())
    OR EXISTS (
      SELECT 1
      FROM public.users u
      WHERE u.id = user_push_tokens.user_id
        AND u.is_active = true
        AND NULLIF(regexp_replace(COALESCE((select auth.jwt()) ->> 'phone', ''), '\D', '', 'g'), '') IS NOT NULL
        AND RIGHT(regexp_replace(COALESCE(u.phone, ''), '\D', '', 'g'), 10)
            = RIGHT(regexp_replace(COALESCE((select auth.jwt()) ->> 'phone', ''), '\D', '', 'g'), 10)
    )
  );

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.user_push_tokens TO authenticated;
GRANT ALL ON TABLE public.user_push_tokens TO service_role;
