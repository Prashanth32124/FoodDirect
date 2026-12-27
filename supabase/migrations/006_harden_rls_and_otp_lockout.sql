-- =============================================================================
-- Food Direct — Audit Batch 1 Security Hardening
-- 1. Move delivery OTP storage out of public.orders into service_role-only
--    public.order_delivery_otps with failed-attempt lockout tracking.
-- 2. Drop legacy public.orders.delivery_otp column (never exposed to Realtime/PostgREST).
-- 3. Drop permissive direct-write RLS policies on restaurants, menu_items, and
--    driver_profiles so mutations flow strictly through validated Next.js APIs.
-- =============================================================================

-- 1. Dedicated service_role-only OTP table
CREATE TABLE IF NOT EXISTS public.order_delivery_otps (
  order_id UUID PRIMARY KEY REFERENCES public.orders(id) ON DELETE CASCADE,
  otp_code TEXT NOT NULL,
  failed_attempts INTEGER NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  locked_until TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_order_delivery_otps_updated_at ON public.order_delivery_otps;
CREATE TRIGGER trg_order_delivery_otps_updated_at
  BEFORE UPDATE ON public.order_delivery_otps
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.order_delivery_otps ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.order_delivery_otps FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.order_delivery_otps TO service_role;

-- Backfill existing OTPs from public.orders (only if column still exists)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'orders'
      AND column_name = 'delivery_otp'
  ) THEN
    INSERT INTO public.order_delivery_otps (order_id, otp_code)
    SELECT id, delivery_otp
    FROM public.orders
    WHERE delivery_otp IS NOT NULL AND btrim(delivery_otp) <> ''
    ON CONFLICT (order_id) DO NOTHING;

    UPDATE public.orders
    SET delivery_otp = NULL
    WHERE delivery_otp IS NOT NULL;

    REVOKE SELECT (delivery_otp), INSERT (delivery_otp), UPDATE (delivery_otp)
      ON public.orders FROM anon, authenticated;

    ALTER TABLE public.orders DROP COLUMN IF EXISTS delivery_otp;
  END IF;
END;
$$;

-- 2. Lock down direct client RLS writes
DROP POLICY IF EXISTS "restaurants_update_own" ON public.restaurants;
DROP POLICY IF EXISTS "menu_items_insert_own" ON public.menu_items;
DROP POLICY IF EXISTS "menu_items_update_own" ON public.menu_items;
DROP POLICY IF EXISTS "menu_items_delete_own" ON public.menu_items;
DROP POLICY IF EXISTS "driver_profiles_update_own" ON public.driver_profiles;
