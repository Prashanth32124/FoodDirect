-- =============================================================================
-- Food Direct — Phase 18: Safe Withdrawal & Refund-to-Source Requests
-- All monetary columns are STRICT INTEGER PAISE.
-- Every balance lock/settlement MUST go through atomic wallet RPCs
-- (`hold_wallet_atomic`, `capture_wallet_hold_atomic`, `release_wallet_hold_atomic`).
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.withdrawal_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id),
  role_context TEXT NOT NULL CHECK (role_context IN ('customer', 'driver')),
  request_type TEXT NOT NULL CHECK (
    request_type IN ('driver_payout', 'order_source_refund', 'manual_bank_withdrawal')
  ),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  source_order_id UUID NULL REFERENCES public.orders(id),
  payout_method TEXT NOT NULL CHECK (
    payout_method IN ('original_source', 'upi', 'bank_transfer')
  ),
  upi_id TEXT NULL,
  account_holder_name TEXT NULL,
  bank_account_number TEXT NULL,
  bank_account_number_last4 TEXT NULL,
  ifsc_code TEXT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (
    status IN ('PENDING', 'APPROVED_PROCESSING', 'PAID', 'REJECTED', 'CANCELLED')
  ),
  utr_or_ref TEXT NULL,
  admin_note TEXT NULL,
  idempotency_key TEXT UNIQUE NOT NULL CHECK (btrim(idempotency_key) <> ''),
  hold_ledger_entry_id UUID NULL REFERENCES public.wallet_ledger(id),
  settlement_ledger_entry_id UUID NULL REFERENCES public.wallet_ledger(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at TIMESTAMPTZ NULL,
  processed_by UUID NULL REFERENCES public.users(id),
  CONSTRAINT chk_order_source_refund_has_order CHECK (
    request_type <> 'order_source_refund' OR source_order_id IS NOT NULL
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_withdrawal_requests_one_active_per_user
  ON public.withdrawal_requests (user_id)
  WHERE status IN ('PENDING', 'APPROVED_PROCESSING');

CREATE INDEX IF NOT EXISTS idx_withdrawal_requests_user_created
  ON public.withdrawal_requests (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_withdrawal_requests_status_created
  ON public.withdrawal_requests (status, created_at DESC);

DROP TRIGGER IF EXISTS trg_withdrawal_requests_updated_at ON public.withdrawal_requests;
CREATE TRIGGER trg_withdrawal_requests_updated_at
  BEFORE UPDATE ON public.withdrawal_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.withdrawal_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "withdrawal_requests_select_own" ON public.withdrawal_requests;
CREATE POLICY "withdrawal_requests_select_own"
  ON public.withdrawal_requests FOR SELECT
  TO authenticated
  USING (user_id = (select auth.uid()));
