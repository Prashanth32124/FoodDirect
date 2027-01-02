-- =============================================================================
-- Food Direct — Phase 26: Automated PayU Settlement / UTR Sync & Ref Separation
-- Separates inbound customer/gateway settlements (PayU -> Food Direct) from
-- outgoing merchant payouts (Food Direct -> Kitchen) and stores idempotent
-- sync history & audit runs.
-- All monetary columns are STRICT INTEGER PAISE.
-- =============================================================================

-- 1. Extend public.order_settlement_splits with inbound gateway settlement
--    tracking and outgoing UTR provenance / mismatch flag.
ALTER TABLE public.order_settlement_splits
  ADD COLUMN IF NOT EXISTS gateway_payment_id TEXT NULL,
  ADD COLUMN IF NOT EXISTS gateway_settlement_id TEXT NULL,
  ADD COLUMN IF NOT EXISTS gateway_settlement_utr TEXT NULL,
  ADD COLUMN IF NOT EXISTS gateway_settlement_status TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (gateway_settlement_status IN (
      'PENDING',
      'IN_PROGRESS',
      'SETTLED',
      'FAILED',
      'API_UNAVAILABLE'
    )),
  ADD COLUMN IF NOT EXISTS gateway_settled_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS gateway_synced_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS gateway_sync_source TEXT NULL
    CHECK (gateway_sync_source IS NULL OR gateway_sync_source IN (
      'CRON',
      'ADMIN',
      'WEBHOOK'
    )),
  ADD COLUMN IF NOT EXISTS outgoing_utr_source TEXT NULL
    CHECK (outgoing_utr_source IS NULL OR outgoing_utr_source IN (
      'MANUAL_ADMIN',
      'PAYU_SPLIT_SYNC',
      'PAYU_SPLIT_WEBHOOK'
    )),
  ADD COLUMN IF NOT EXISTS outgoing_utr_matches_customer_ref BOOLEAN NOT NULL DEFAULT false;

-- 2. Backfill gateway_payment_id and flag rows (e.g. FD-2V6Y8A) where the
--    recorded settlement_utr equals the customer's PayU payment ID without
--    altering historical SETTLED state.
UPDATE public.order_settlement_splits s
SET
  gateway_payment_id = COALESCE(s.gateway_payment_id, NULLIF(trim(o.pg_payment_id), '')),
  outgoing_utr_matches_customer_ref = (
    s.settlement_utr IS NOT NULL
    AND o.pg_payment_id IS NOT NULL
    AND NULLIF(trim(o.pg_payment_id), '') IS NOT NULL
    AND trim(s.settlement_utr) = trim(o.pg_payment_id)
  )
FROM public.orders o
WHERE o.id = s.order_id;

-- 3. Idempotent store of normalized PayU settlement records (never stores raw
--    bank account numbers or credentials).
CREATE TABLE IF NOT EXISTS public.payu_gateway_settlements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key TEXT NOT NULL UNIQUE,
  settlement_scope TEXT NOT NULL CHECK (
    settlement_scope IN ('GATEWAY_INBOUND', 'MERCHANT_SPLIT_OUTGOING')
  ),
  order_id UUID NULL REFERENCES public.orders(id) ON DELETE SET NULL,
  split_id UUID NULL REFERENCES public.order_settlement_splits(id) ON DELETE SET NULL,
  mihpayid TEXT NULL,
  txnid TEXT NULL,
  payu_settlement_id TEXT NULL,
  utr_number TEXT NULL,
  merchant_mid TEXT NULL,
  amount_paise INTEGER NULL CHECK (amount_paise IS NULL OR amount_paise >= 0),
  settlement_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (
    settlement_status IN ('PENDING', 'IN_PROGRESS', 'SETTLED', 'FAILED', 'API_UNAVAILABLE')
  ),
  settled_at TIMESTAMPTZ NULL,
  sync_source TEXT NOT NULL CHECK (sync_source IN ('CRON', 'ADMIN', 'WEBHOOK')),
  synced_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_payu_gateway_settlements_mihpayid
  ON public.payu_gateway_settlements (mihpayid);

CREATE INDEX IF NOT EXISTS idx_payu_gateway_settlements_order_id
  ON public.payu_gateway_settlements (order_id);

CREATE INDEX IF NOT EXISTS idx_payu_gateway_settlements_utr_number
  ON public.payu_gateway_settlements (utr_number);

DROP TRIGGER IF EXISTS trg_payu_gateway_settlements_updated_at ON public.payu_gateway_settlements;
CREATE TRIGGER trg_payu_gateway_settlements_updated_at
  BEFORE UPDATE ON public.payu_gateway_settlements
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.payu_gateway_settlements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.payu_gateway_settlements FROM anon, authenticated;
GRANT SELECT ON public.payu_gateway_settlements TO authenticated;

DROP POLICY IF EXISTS "payu_gateway_settlements_admin_select" ON public.payu_gateway_settlements;
CREATE POLICY "payu_gateway_settlements_admin_select"
  ON public.payu_gateway_settlements FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.users u
      WHERE u.id = (SELECT auth.uid())
        AND (u.role = 'admin' OR u.admin_role IN ('ADMIN', 'SUPER_ADMIN'))
    )
  );

-- 4. Audit log of automated/manual PayU settlement sync runs.
CREATE TABLE IF NOT EXISTS public.payu_settlement_sync_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  trigger_source TEXT NOT NULL CHECK (trigger_source IN ('CRON', 'ADMIN', 'WEBHOOK')),
  status TEXT NOT NULL CHECK (
    status IN ('OK', 'PARTIAL', 'API_UNAVAILABLE', 'SKIPPED_UNCONFIGURED', 'ERROR')
  ),
  date_ist TEXT NULL,
  fetched_count INTEGER NOT NULL DEFAULT 0 CHECK (fetched_count >= 0),
  matched_orders_count INTEGER NOT NULL DEFAULT 0 CHECK (matched_orders_count >= 0),
  gateway_utrs_recorded INTEGER NOT NULL DEFAULT 0 CHECK (gateway_utrs_recorded >= 0),
  merchant_utrs_recorded INTEGER NOT NULL DEFAULT 0 CHECK (merchant_utrs_recorded >= 0),
  http_status INTEGER NULL,
  message TEXT NULL,
  triggered_by UUID NULL REFERENCES public.users(id) ON DELETE SET NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_payu_settlement_sync_runs_finished_at
  ON public.payu_settlement_sync_runs (finished_at DESC);

ALTER TABLE public.payu_settlement_sync_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.payu_settlement_sync_runs FROM anon, authenticated;
GRANT SELECT ON public.payu_settlement_sync_runs TO authenticated;

DROP POLICY IF EXISTS "payu_settlement_sync_runs_admin_select" ON public.payu_settlement_sync_runs;
CREATE POLICY "payu_settlement_sync_runs_admin_select"
  ON public.payu_settlement_sync_runs FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.users u
      WHERE u.id = (SELECT auth.uid())
        AND (u.role = 'admin' OR u.admin_role IN ('ADMIN', 'SUPER_ADMIN'))
    )
  );
