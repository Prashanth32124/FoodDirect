-- =============================================================================
-- Food Direct — Cashfree Wallet Top-Up Orders Table
-- All monetary columns are STRICT INTEGER PAISE.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.wallet_topup_orders (
  id TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES public.users(id),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'PAID', 'FAILED')),
  payment_session_id TEXT,
  cf_order_id TEXT,
  cf_payment_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_wallet_topup_orders_updated_at ON public.wallet_topup_orders;
CREATE TRIGGER trg_wallet_topup_orders_updated_at
  BEFORE UPDATE ON public.wallet_topup_orders
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE INDEX IF NOT EXISTS idx_wallet_topup_orders_user_created
  ON public.wallet_topup_orders(user_id, created_at DESC);

ALTER TABLE public.wallet_topup_orders ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "wallet_topup_orders_select_own" ON public.wallet_topup_orders;
CREATE POLICY "wallet_topup_orders_select_own"
  ON public.wallet_topup_orders FOR SELECT
  TO authenticated
  USING (user_id = (select auth.uid()));
