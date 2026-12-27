-- =============================================================================
-- Food Direct — Phase 1 Atomic Wallet RPCs, RLS Policies & Realtime
--
-- Safeguard: Every atomic wallet RPC initializes wallet_accounts via
-- INSERT ... ON CONFLICT (user_id) DO NOTHING and acquires a row lock via
-- SELECT ... FOR UPDATE BEFORE checking wallet_ledger for idempotency_key,
-- guaranteeing clean serialization under concurrent duplicate requests.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. credit_wallet_atomic
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.credit_wallet_atomic(
  p_user_id UUID,
  p_amount_paise INTEGER,
  p_entry_type TEXT,
  p_order_id UUID,
  p_note TEXT,
  p_idempotency_key TEXT
)
RETURNS public.wallet_ledger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_wallet public.wallet_accounts%ROWTYPE;
  v_existing public.wallet_ledger%ROWTYPE;
  v_ledger public.wallet_ledger%ROWTYPE;
  v_new_balance INTEGER;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_INPUT: p_user_id is required';
  END IF;

  IF p_amount_paise IS NULL OR p_amount_paise <= 0 THEN
    RAISE EXCEPTION 'INVALID_INPUT: p_amount_paise must be a positive integer';
  END IF;

  IF p_entry_type IS NULL OR p_entry_type NOT IN ('CREDIT', 'TRAVEL_COMP', 'DRIVER_EARNING') THEN
    RAISE EXCEPTION 'INVALID_INPUT: invalid credit entry_type %', p_entry_type;
  END IF;

  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN
    RAISE EXCEPTION 'INVALID_INPUT: p_idempotency_key is required';
  END IF;

  INSERT INTO public.wallet_accounts (user_id)
  VALUES (p_user_id)
  ON CONFLICT (user_id) DO NOTHING;

  SELECT * INTO v_wallet
  FROM public.wallet_accounts
  WHERE user_id = p_user_id
  FOR UPDATE;

  SELECT * INTO v_existing
  FROM public.wallet_ledger
  WHERE idempotency_key = p_idempotency_key;

  IF FOUND THEN
    RETURN v_existing;
  END IF;

  v_new_balance := v_wallet.cached_balance_paise + p_amount_paise;

  UPDATE public.wallet_accounts
  SET cached_balance_paise = v_new_balance
  WHERE id = v_wallet.id;

  INSERT INTO public.wallet_ledger (
    wallet_id,
    order_id,
    entry_type,
    amount_paise,
    balance_after_paise,
    note,
    idempotency_key
  )
  VALUES (
    v_wallet.id,
    p_order_id,
    p_entry_type,
    p_amount_paise,
    v_new_balance,
    p_note,
    p_idempotency_key
  )
  RETURNING * INTO v_ledger;

  RETURN v_ledger;
END;
$$;

-- -----------------------------------------------------------------------------
-- 2. hold_wallet_atomic
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.hold_wallet_atomic(
  p_user_id UUID,
  p_amount_paise INTEGER,
  p_order_id UUID,
  p_note TEXT,
  p_idempotency_key TEXT
)
RETURNS public.wallet_ledger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_wallet public.wallet_accounts%ROWTYPE;
  v_existing public.wallet_ledger%ROWTYPE;
  v_ledger public.wallet_ledger%ROWTYPE;
  v_new_cached INTEGER;
  v_new_held INTEGER;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_INPUT: p_user_id is required';
  END IF;

  IF p_amount_paise IS NULL OR p_amount_paise <= 0 THEN
    RAISE EXCEPTION 'INVALID_INPUT: p_amount_paise must be a positive integer';
  END IF;

  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN
    RAISE EXCEPTION 'INVALID_INPUT: p_idempotency_key is required';
  END IF;

  INSERT INTO public.wallet_accounts (user_id)
  VALUES (p_user_id)
  ON CONFLICT (user_id) DO NOTHING;

  SELECT * INTO v_wallet
  FROM public.wallet_accounts
  WHERE user_id = p_user_id
  FOR UPDATE;

  SELECT * INTO v_existing
  FROM public.wallet_ledger
  WHERE idempotency_key = p_idempotency_key;

  IF FOUND THEN
    RETURN v_existing;
  END IF;

  IF v_wallet.cached_balance_paise < p_amount_paise THEN
    RAISE EXCEPTION 'INSUFFICIENT_WALLET_BALANCE: available % paise, requested % paise',
      v_wallet.cached_balance_paise, p_amount_paise;
  END IF;

  v_new_cached := v_wallet.cached_balance_paise - p_amount_paise;
  v_new_held := v_wallet.held_balance_paise + p_amount_paise;

  UPDATE public.wallet_accounts
  SET cached_balance_paise = v_new_cached,
      held_balance_paise = v_new_held
  WHERE id = v_wallet.id;

  INSERT INTO public.wallet_ledger (
    wallet_id,
    order_id,
    entry_type,
    amount_paise,
    balance_after_paise,
    note,
    idempotency_key
  )
  VALUES (
    v_wallet.id,
    p_order_id,
    'HOLD',
    p_amount_paise,
    v_new_cached,
    p_note,
    p_idempotency_key
  )
  RETURNING * INTO v_ledger;

  RETURN v_ledger;
END;
$$;

-- -----------------------------------------------------------------------------
-- 3. release_wallet_hold_atomic
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.release_wallet_hold_atomic(
  p_user_id UUID,
  p_amount_paise INTEGER,
  p_order_id UUID,
  p_note TEXT,
  p_idempotency_key TEXT
)
RETURNS public.wallet_ledger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_wallet public.wallet_accounts%ROWTYPE;
  v_existing public.wallet_ledger%ROWTYPE;
  v_ledger public.wallet_ledger%ROWTYPE;
  v_new_cached INTEGER;
  v_new_held INTEGER;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_INPUT: p_user_id is required';
  END IF;

  IF p_amount_paise IS NULL OR p_amount_paise <= 0 THEN
    RAISE EXCEPTION 'INVALID_INPUT: p_amount_paise must be a positive integer';
  END IF;

  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN
    RAISE EXCEPTION 'INVALID_INPUT: p_idempotency_key is required';
  END IF;

  INSERT INTO public.wallet_accounts (user_id)
  VALUES (p_user_id)
  ON CONFLICT (user_id) DO NOTHING;

  SELECT * INTO v_wallet
  FROM public.wallet_accounts
  WHERE user_id = p_user_id
  FOR UPDATE;

  SELECT * INTO v_existing
  FROM public.wallet_ledger
  WHERE idempotency_key = p_idempotency_key;

  IF FOUND THEN
    RETURN v_existing;
  END IF;

  IF v_wallet.held_balance_paise < p_amount_paise THEN
    RAISE EXCEPTION 'INSUFFICIENT_HELD_BALANCE: held % paise, requested % paise',
      v_wallet.held_balance_paise, p_amount_paise;
  END IF;

  v_new_cached := v_wallet.cached_balance_paise + p_amount_paise;
  v_new_held := v_wallet.held_balance_paise - p_amount_paise;

  UPDATE public.wallet_accounts
  SET cached_balance_paise = v_new_cached,
      held_balance_paise = v_new_held
  WHERE id = v_wallet.id;

  INSERT INTO public.wallet_ledger (
    wallet_id,
    order_id,
    entry_type,
    amount_paise,
    balance_after_paise,
    note,
    idempotency_key
  )
  VALUES (
    v_wallet.id,
    p_order_id,
    'RELEASE',
    p_amount_paise,
    v_new_cached,
    p_note,
    p_idempotency_key
  )
  RETURNING * INTO v_ledger;

  RETURN v_ledger;
END;
$$;

-- -----------------------------------------------------------------------------
-- 4. capture_wallet_hold_atomic
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.capture_wallet_hold_atomic(
  p_user_id UUID,
  p_amount_paise INTEGER,
  p_order_id UUID,
  p_note TEXT,
  p_idempotency_key TEXT
)
RETURNS public.wallet_ledger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_wallet public.wallet_accounts%ROWTYPE;
  v_existing public.wallet_ledger%ROWTYPE;
  v_ledger public.wallet_ledger%ROWTYPE;
  v_new_held INTEGER;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_INPUT: p_user_id is required';
  END IF;

  IF p_amount_paise IS NULL OR p_amount_paise <= 0 THEN
    RAISE EXCEPTION 'INVALID_INPUT: p_amount_paise must be a positive integer';
  END IF;

  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN
    RAISE EXCEPTION 'INVALID_INPUT: p_idempotency_key is required';
  END IF;

  INSERT INTO public.wallet_accounts (user_id)
  VALUES (p_user_id)
  ON CONFLICT (user_id) DO NOTHING;

  SELECT * INTO v_wallet
  FROM public.wallet_accounts
  WHERE user_id = p_user_id
  FOR UPDATE;

  SELECT * INTO v_existing
  FROM public.wallet_ledger
  WHERE idempotency_key = p_idempotency_key;

  IF FOUND THEN
    RETURN v_existing;
  END IF;

  IF v_wallet.held_balance_paise < p_amount_paise THEN
    RAISE EXCEPTION 'INSUFFICIENT_HELD_BALANCE: held % paise, requested % paise',
      v_wallet.held_balance_paise, p_amount_paise;
  END IF;

  v_new_held := v_wallet.held_balance_paise - p_amount_paise;

  UPDATE public.wallet_accounts
  SET held_balance_paise = v_new_held
  WHERE id = v_wallet.id;

  INSERT INTO public.wallet_ledger (
    wallet_id,
    order_id,
    entry_type,
    amount_paise,
    balance_after_paise,
    note,
    idempotency_key
  )
  VALUES (
    v_wallet.id,
    p_order_id,
    'DEBIT',
    p_amount_paise,
    v_wallet.cached_balance_paise,
    p_note,
    p_idempotency_key
  )
  RETURNING * INTO v_ledger;

  RETURN v_ledger;
END;
$$;

-- Lock down wallet RPC execution strictly to service_role (AGENTS.md Rules #3 & #6)
REVOKE ALL ON FUNCTION public.credit_wallet_atomic(UUID, INTEGER, TEXT, UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.hold_wallet_atomic(UUID, INTEGER, UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.release_wallet_hold_atomic(UUID, INTEGER, UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.capture_wallet_hold_atomic(UUID, INTEGER, UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.credit_wallet_atomic(UUID, INTEGER, TEXT, UUID, TEXT, TEXT)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.hold_wallet_atomic(UUID, INTEGER, UUID, TEXT, TEXT)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.release_wallet_hold_atomic(UUID, INTEGER, UUID, TEXT, TEXT)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.capture_wallet_hold_atomic(UUID, INTEGER, UUID, TEXT, TEXT)
  TO service_role;

-- -----------------------------------------------------------------------------
-- Row-Level Security (RLS) on all 9 tables
-- Uses TO authenticated + (select auth.uid()) — never deprecated auth.role().
-- Admins operate exclusively through Next.js backend routes using service_role.
-- -----------------------------------------------------------------------------
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.restaurants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.menu_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wallet_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wallet_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payout_transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.driver_profiles ENABLE ROW LEVEL SECURITY;

-- users: read own profile only (no client-side role self-mutation)
CREATE POLICY "users_select_own"
  ON public.users FOR SELECT
  TO authenticated
  USING (id = (select auth.uid()));

-- restaurants: owners read & update their own restaurant only
-- (public catalog reads go through Next.js backend projecting safe columns,
--  hiding qr_secret_token and pg_beneficiary_id)
CREATE POLICY "restaurants_select_own"
  ON public.restaurants FOR SELECT
  TO authenticated
  USING (owner_user_id = (select auth.uid()));

CREATE POLICY "restaurants_update_own"
  ON public.restaurants FOR UPDATE
  TO authenticated
  USING (owner_user_id = (select auth.uid()))
  WITH CHECK (owner_user_id = (select auth.uid()));

-- menu_items: authenticated users can read available items; owners manage their own menu
CREATE POLICY "menu_items_select_available_or_own"
  ON public.menu_items FOR SELECT
  TO authenticated
  USING (
    is_available = true
    OR EXISTS (
      SELECT 1
      FROM public.restaurants r
      WHERE r.id = menu_items.restaurant_id
        AND r.owner_user_id = (select auth.uid())
    )
  );

CREATE POLICY "menu_items_insert_own"
  ON public.menu_items FOR INSERT
  TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.restaurants r
      WHERE r.id = menu_items.restaurant_id
        AND r.owner_user_id = (select auth.uid())
    )
  );

CREATE POLICY "menu_items_update_own"
  ON public.menu_items FOR UPDATE
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.restaurants r
      WHERE r.id = menu_items.restaurant_id
        AND r.owner_user_id = (select auth.uid())
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.restaurants r
      WHERE r.id = menu_items.restaurant_id
        AND r.owner_user_id = (select auth.uid())
    )
  );

CREATE POLICY "menu_items_delete_own"
  ON public.menu_items FOR DELETE
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.restaurants r
      WHERE r.id = menu_items.restaurant_id
        AND r.owner_user_id = (select auth.uid())
    )
  );

-- wallet_accounts: read own row only (zero client write policies)
CREATE POLICY "wallet_accounts_select_own"
  ON public.wallet_accounts FOR SELECT
  TO authenticated
  USING (user_id = (select auth.uid()));

-- wallet_ledger: read own wallet ledger rows only (zero client write policies)
CREATE POLICY "wallet_ledger_select_own"
  ON public.wallet_ledger FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.wallet_accounts w
      WHERE w.id = wallet_ledger.wallet_id
        AND w.user_id = (select auth.uid())
    )
  );

-- orders: customers see own, merchants see own restaurant's, drivers see assigned
-- or unassigned CONFIRMED jobs
CREATE POLICY "orders_select_customer"
  ON public.orders FOR SELECT
  TO authenticated
  USING (customer_id = (select auth.uid()));

CREATE POLICY "orders_select_merchant"
  ON public.orders FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.restaurants r
      WHERE r.id = orders.restaurant_id
        AND r.owner_user_id = (select auth.uid())
    )
  );

CREATE POLICY "orders_select_driver"
  ON public.orders FOR SELECT
  TO authenticated
  USING (
    driver_id = (select auth.uid())
    OR (
      status = 'CONFIRMED'
      AND driver_id IS NULL
      AND EXISTS (
        SELECT 1
        FROM public.users u
        WHERE u.id = (select auth.uid())
          AND u.role = 'driver'
          AND u.is_active = true
      )
    )
  );

-- order_items: inherits visibility from parent orders row
CREATE POLICY "order_items_select_visible_order"
  ON public.order_items FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.orders o
      WHERE o.id = order_items.order_id
        AND (
          o.customer_id = (select auth.uid())
          OR o.driver_id = (select auth.uid())
          OR EXISTS (
            SELECT 1
            FROM public.restaurants r
            WHERE r.id = o.restaurant_id
              AND r.owner_user_id = (select auth.uid())
          )
          OR (
            o.status = 'CONFIRMED'
            AND o.driver_id IS NULL
            AND EXISTS (
              SELECT 1
              FROM public.users u
              WHERE u.id = (select auth.uid())
                AND u.role = 'driver'
                AND u.is_active = true
            )
          )
        )
    )
  );

-- payout_transfers: drivers see own DRIVER payouts; merchants see own RESTAURANT payouts
CREATE POLICY "payout_transfers_select_driver"
  ON public.payout_transfers FOR SELECT
  TO authenticated
  USING (
    recipient_type = 'DRIVER'
    AND recipient_id = (select auth.uid())
  );

CREATE POLICY "payout_transfers_select_merchant"
  ON public.payout_transfers FOR SELECT
  TO authenticated
  USING (
    recipient_type = 'RESTAURANT'
    AND EXISTS (
      SELECT 1
      FROM public.restaurants r
      WHERE r.id = payout_transfers.recipient_id
        AND r.owner_user_id = (select auth.uid())
    )
  );

-- driver_profiles: drivers read & update only their own profile
CREATE POLICY "driver_profiles_select_own"
  ON public.driver_profiles FOR SELECT
  TO authenticated
  USING (user_id = (select auth.uid()));

CREATE POLICY "driver_profiles_update_own"
  ON public.driver_profiles FOR UPDATE
  TO authenticated
  USING (user_id = (select auth.uid()))
  WITH CHECK (user_id = (select auth.uid()));

-- -----------------------------------------------------------------------------
-- Supabase Realtime Publication on orders and payout_transfers
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'orders'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.orders;
    END IF;

    IF NOT EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'payout_transfers'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.payout_transfers;
    END IF;
  END IF;
END;
$$;
