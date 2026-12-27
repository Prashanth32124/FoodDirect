-- 009_finance_audit_and_payout_guards.sql
-- Audit Batch 4: Admin override audit trail, unique UTR settlement guard,
-- persisted Cashfree payment session ID, and immutable delivered_at timestamp.

ALTER TABLE public.payout_transfers
  ADD COLUMN IF NOT EXISTS overridden_by UUID REFERENCES public.users(id),
  ADD COLUMN IF NOT EXISTS overridden_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS override_note TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_payout_transfers_unique_utr
  ON public.payout_transfers (UPPER(BTRIM(pg_transfer_ref)))
  WHERE pg_transfer_ref IS NOT NULL
    AND BTRIM(pg_transfer_ref) <> ''
    AND status IN ('SUCCESS', 'MANUAL_PAID');

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS pg_payment_session_id TEXT,
  ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ;
