-- =============================================================================
-- Food Direct — Audit Batch 3 State Machine & Concurrency Locks
-- 1. Enforce at most one active delivery per driver in PostgreSQL.
-- 2. Persist merchant kitchen-ready timestamp (`merchant_ready_at`).
-- 3. Add service_role-only atomic OTP failure counter RPC to eliminate
--    concurrent read-modify-write lockout bypass on `order_delivery_otps`.
-- =============================================================================

CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_one_active_per_driver
  ON public.orders (driver_id)
  WHERE driver_id IS NOT NULL
    AND status IN (
      'DRIVER_ASSIGNED',
      'DRIVER_AT_RESTAURANT',
      'QR_SCANNED_PAID',
      'OUT_FOR_DELIVERY'
    );

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS merchant_ready_at TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION public.record_delivery_otp_failure(
  p_order_id UUID,
  p_max_attempts INT DEFAULT 5,
  p_lock_minutes INT DEFAULT 15
)
RETURNS TABLE (failed_attempts INT, locked_until TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  UPDATE public.order_delivery_otps AS o
  SET
    failed_attempts = o.failed_attempts + 1,
    locked_until = CASE
      WHEN o.failed_attempts + 1 >= p_max_attempts
        THEN now() + make_interval(mins => p_lock_minutes)
      ELSE o.locked_until
    END,
    updated_at = now()
  WHERE o.order_id = p_order_id
  RETURNING o.failed_attempts, o.locked_until;
END;
$$;

REVOKE ALL ON FUNCTION public.record_delivery_otp_failure(UUID, INT, INT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_delivery_otp_failure(UUID, INT, INT)
  TO service_role;
