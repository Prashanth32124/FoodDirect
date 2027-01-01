-- =============================================================================
-- Food Direct — Phase 22: Multi-Order Simultaneous Source Refunds
-- Allows one customer to hold multiple concurrent order_source_refund requests
-- across DIFFERENT cancelled paid online orders (one active request per order),
-- while keeping the single-active-per-user guard strictly for driver payouts
-- and manual bank withdrawals. Also enforces the per-order online-paid cap.
-- =============================================================================

-- 1. Narrow single-active-per-user index strictly to non-source-refund payouts
DROP INDEX IF EXISTS public.idx_withdrawal_requests_one_active_per_user;
CREATE UNIQUE INDEX idx_withdrawal_requests_one_active_per_user
  ON public.withdrawal_requests (user_id)
  WHERE request_type <> 'order_source_refund'
    AND status IN ('PENDING', 'APPROVED_PROCESSING', 'PROCESSING_PAYU');

-- 2. Enforce at most one active source refund request per source_order_id
DROP INDEX IF EXISTS public.idx_withdrawal_requests_one_active_per_order;
CREATE UNIQUE INDEX idx_withdrawal_requests_one_active_per_order
  ON public.withdrawal_requests (source_order_id)
  WHERE request_type = 'order_source_refund'
    AND source_order_id IS NOT NULL
    AND status IN ('PENDING', 'APPROVED_PROCESSING', 'PROCESSING_PAYU');

CREATE INDEX IF NOT EXISTS idx_withdrawal_requests_source_order_status
  ON public.withdrawal_requests (source_order_id, status)
  WHERE source_order_id IS NOT NULL;

-- 3. Enforce per-order cumulative online refund cap atomically on INSERT
CREATE OR REPLACE FUNCTION public.check_order_source_refund_cap()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_paid_online INTEGER;
  v_committed INTEGER;
BEGIN
  IF NEW.request_type <> 'order_source_refund' OR NEW.source_order_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT COALESCE(upi_paid_paise, 0)
  INTO v_paid_online
  FROM public.orders
  WHERE id = NEW.source_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'ORDER_NOT_FOUND: source order % does not exist', NEW.source_order_id
      USING ERRCODE = '23503';
  END IF;

  SELECT COALESCE(SUM(amount_paise), 0)
  INTO v_committed
  FROM public.withdrawal_requests
  WHERE source_order_id = NEW.source_order_id
    AND request_type = 'order_source_refund'
    AND status IN ('PENDING', 'APPROVED_PROCESSING', 'PROCESSING_PAYU', 'PAID');

  IF (v_committed + NEW.amount_paise) > v_paid_online THEN
    RAISE EXCEPTION 'AMOUNT_EXCEEDS_ORDER_PAID: committed % + requested % exceeds paid online % paise',
      v_committed, NEW.amount_paise, v_paid_online
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_check_order_source_refund_cap ON public.withdrawal_requests;
CREATE TRIGGER trg_check_order_source_refund_cap
  BEFORE INSERT ON public.withdrawal_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.check_order_source_refund_cap();
