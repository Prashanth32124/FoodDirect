-- =============================================================================
-- Food Direct — Phase 19: Driver Tips, Individual Restaurant Pickup QRs,
-- Atomic 3-Way Settlement Splits & Withdrawal Column-Level Security Fix
-- All monetary columns are STRICT INTEGER PAISE.
-- =============================================================================

-- 1. Tighten public.withdrawal_requests column-level privileges so raw
--    bank_account_number and ifsc_code can NEVER be read directly via PostgREST.
REVOKE ALL ON public.withdrawal_requests FROM anon, authenticated;
GRANT SELECT (
  id,
  user_id,
  role_context,
  request_type,
  amount_paise,
  source_order_id,
  payout_method,
  upi_id,
  account_holder_name,
  bank_account_number_last4,
  status,
  utr_or_ref,
  admin_note,
  idempotency_key,
  hold_ledger_entry_id,
  settlement_ledger_entry_id,
  created_at,
  updated_at,
  processed_at,
  processed_by
) ON public.withdrawal_requests TO authenticated;

-- 2. Driver Tips on public.orders (0% platform cut, no extra tax on tip)
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS tip_paise INTEGER NOT NULL DEFAULT 0
  CHECK (tip_paise >= 0 AND tip_paise <= 50000);

-- 3. Individual Restaurant QR & Payout Metadata on public.restaurants
ALTER TABLE public.restaurants
  ADD COLUMN IF NOT EXISTS qr_token_version INTEGER NOT NULL DEFAULT 1
    CHECK (qr_token_version >= 1),
  ADD COLUMN IF NOT EXISTS payu_child_merchant_key TEXT NULL,
  ADD COLUMN IF NOT EXISTS payout_account_holder TEXT NULL,
  ADD COLUMN IF NOT EXISTS payout_upi_id TEXT NULL,
  ADD COLUMN IF NOT EXISTS payout_bank_last4 TEXT NULL,
  ADD COLUMN IF NOT EXISTS payout_ifsc TEXT NULL,
  ADD COLUMN IF NOT EXISTS settlement_mode TEXT NOT NULL DEFAULT 'ledger_manual'
    CHECK (settlement_mode IN ('ledger_manual', 'payu_split'));

-- Server-only table for full restaurant bank account numbers (never client-readable)
CREATE TABLE IF NOT EXISTS public.restaurant_payout_accounts (
  restaurant_id UUID PRIMARY KEY REFERENCES public.restaurants(id) ON DELETE CASCADE,
  bank_account_number TEXT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_restaurant_payout_accounts_updated_at ON public.restaurant_payout_accounts;
CREATE TRIGGER trg_restaurant_payout_accounts_updated_at
  BEFORE UPDATE ON public.restaurant_payout_accounts
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.restaurant_payout_accounts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.restaurant_payout_accounts FROM anon, authenticated;

-- 4. Atomic 3-Way Order Settlement Splits
CREATE TABLE IF NOT EXISTS public.order_settlement_splits (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL UNIQUE REFERENCES public.orders(id) ON DELETE CASCADE,
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id),
  driver_id UUID NULL REFERENCES public.users(id),
  gross_total_paise INTEGER NOT NULL CHECK (gross_total_paise > 0),
  restaurant_amount_paise INTEGER NOT NULL CHECK (restaurant_amount_paise >= 0),
  driver_delivery_paise INTEGER NOT NULL CHECK (driver_delivery_paise >= 0),
  driver_tip_paise INTEGER NOT NULL DEFAULT 0 CHECK (driver_tip_paise >= 0),
  platform_fee_paise INTEGER NOT NULL DEFAULT 0 CHECK (platform_fee_paise >= 0),
  restaurant_status TEXT NOT NULL DEFAULT 'HELD_PENDING_PICKUP' CHECK (
    restaurant_status IN (
      'HELD_PENDING_PICKUP',
      'RELEASED_ON_QR_SCAN',
      'PAYU_RELEASE_REQUESTED',
      'SETTLED',
      'REFUNDED_REVERSED'
    )
  ),
  driver_status TEXT NOT NULL DEFAULT 'HELD_PENDING_DELIVERY' CHECK (
    driver_status IN (
      'HELD_PENDING_DELIVERY',
      'CREDITED_TO_WALLET',
      'REFUNDED_REVERSED'
    )
  ),
  qr_scanned_at TIMESTAMPTZ NULL,
  qr_scanned_by UUID NULL REFERENCES public.users(id),
  qr_scan_distance_m INTEGER NULL,
  qr_proximity_flagged BOOLEAN NOT NULL DEFAULT false,
  payu_split_ref TEXT NULL,
  payu_release_response JSONB NULL,
  settled_at TIMESTAMPTZ NULL,
  settlement_utr TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chk_order_settlement_splits_sum CHECK (
    gross_total_paise =
      restaurant_amount_paise +
      driver_delivery_paise +
      driver_tip_paise +
      platform_fee_paise
  )
);

CREATE INDEX IF NOT EXISTS idx_order_settlement_splits_rest_status
  ON public.order_settlement_splits (restaurant_status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_order_settlement_splits_restaurant
  ON public.order_settlement_splits (restaurant_id, restaurant_status);

CREATE INDEX IF NOT EXISTS idx_order_settlement_splits_driver
  ON public.order_settlement_splits (driver_id, driver_status);

DROP TRIGGER IF EXISTS trg_order_settlement_splits_updated_at ON public.order_settlement_splits;
CREATE TRIGGER trg_order_settlement_splits_updated_at
  BEFORE UPDATE ON public.order_settlement_splits
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.order_settlement_splits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.order_settlement_splits FROM anon;

DROP POLICY IF EXISTS "splits_admin_all" ON public.order_settlement_splits;
CREATE POLICY "splits_admin_all"
  ON public.order_settlement_splits FOR ALL
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.users u
      WHERE u.id = (SELECT auth.uid())
        AND (u.role = 'admin' OR u.admin_role IN ('ADMIN', 'SUPER_ADMIN'))
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.users u
      WHERE u.id = (SELECT auth.uid())
        AND (u.role = 'admin' OR u.admin_role IN ('ADMIN', 'SUPER_ADMIN'))
    )
  );

DROP POLICY IF EXISTS "splits_owner_select" ON public.order_settlement_splits;
CREATE POLICY "splits_owner_select"
  ON public.order_settlement_splits FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.restaurants r
      WHERE r.id = restaurant_id
        AND r.owner_user_id = (SELECT auth.uid())
    )
  );

DROP POLICY IF EXISTS "splits_driver_select" ON public.order_settlement_splits;
CREATE POLICY "splits_driver_select"
  ON public.order_settlement_splits FOR SELECT
  TO authenticated
  USING (driver_id = (SELECT auth.uid()));
