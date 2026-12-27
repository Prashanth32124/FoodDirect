-- =============================================================================
-- Food Direct — Migration 012: Razorpay Payment & Refund Metadata
-- =============================================================================

-- Store gateway payment ID (e.g., Razorpay pay_xxx) on orders for refunds & audits
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS pg_payment_id TEXT NULL;

CREATE INDEX IF NOT EXISTS idx_orders_pg_payment_session_id
  ON public.orders(pg_payment_session_id)
  WHERE pg_payment_session_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_orders_pg_payment_id
  ON public.orders(pg_payment_id)
  WHERE pg_payment_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_wallet_topup_payment_session_id
  ON public.wallet_topup_orders(payment_session_id)
  WHERE payment_session_id IS NOT NULL;

-- Track gateway refund ID (e.g., rfnd_xxx) & acquirer metadata on refund_tickets
ALTER TABLE public.refund_tickets
  ADD COLUMN IF NOT EXISTS gateway_refund_id TEXT NULL,
  ADD COLUMN IF NOT EXISTS gateway_refund_meta JSONB NULL;

CREATE INDEX IF NOT EXISTS idx_refund_tickets_gateway_refund_id
  ON public.refund_tickets(gateway_refund_id)
  WHERE gateway_refund_id IS NOT NULL;
