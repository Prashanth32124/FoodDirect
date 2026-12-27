-- =============================================================================
-- Food Direct — Phase 1 Initial PostgreSQL Schema
-- All monetary columns are STRICT INTEGER PAISE (e.g. ₹180.50 = 18050).
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- Generic updated_at trigger helper
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- Immutability guard for wallet_ledger (AGENTS.md Rule #3)
CREATE OR REPLACE FUNCTION public.prevent_wallet_ledger_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'wallet_ledger is immutable; % operations are prohibited', TG_OP;
END;
$$;

-- -----------------------------------------------------------------------------
-- 1. users (intentionally no hard FK to auth.users so local seeding works cleanly;
--    real Supabase Phone OTP users are auto-provisioned in GET /api/me)
-- -----------------------------------------------------------------------------
CREATE TABLE public.users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  phone TEXT UNIQUE NOT NULL,
  full_name TEXT,
  role TEXT NOT NULL DEFAULT 'customer'
    CHECK (role IN ('customer', 'driver', 'merchant', 'admin')),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- -----------------------------------------------------------------------------
-- 2. restaurants
-- -----------------------------------------------------------------------------
CREATE TABLE public.restaurants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id UUID NOT NULL REFERENCES public.users(id),
  name TEXT NOT NULL,
  area TEXT NOT NULL,
  address TEXT NOT NULL,
  lat DOUBLE PRECISION NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng DOUBLE PRECISION NOT NULL CHECK (lng BETWEEN -180 AND 180),
  qr_secret_token TEXT UNIQUE NOT NULL,
  pg_beneficiary_id TEXT,
  is_open BOOLEAN NOT NULL DEFAULT true,
  avg_prep_mins INTEGER NOT NULL DEFAULT 20 CHECK (avg_prep_mins > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- -----------------------------------------------------------------------------
-- 3. menu_items
-- -----------------------------------------------------------------------------
CREATE TABLE public.menu_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  is_veg BOOLEAN NOT NULL DEFAULT true,
  dine_in_price_paise INTEGER NOT NULL CHECK (dine_in_price_paise > 0),
  is_available BOOLEAN NOT NULL DEFAULT true,
  menu_proof_photo_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- -----------------------------------------------------------------------------
-- 4. wallet_accounts
-- -----------------------------------------------------------------------------
CREATE TABLE public.wallet_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID UNIQUE NOT NULL REFERENCES public.users(id),
  cached_balance_paise INTEGER NOT NULL DEFAULT 0 CHECK (cached_balance_paise >= 0),
  held_balance_paise INTEGER NOT NULL DEFAULT 0 CHECK (held_balance_paise >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_wallet_accounts_updated_at
  BEFORE UPDATE ON public.wallet_accounts
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 5. orders (created before wallet_ledger so wallet_ledger.order_id can FK)
-- -----------------------------------------------------------------------------
CREATE TABLE public.orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_code TEXT UNIQUE NOT NULL,
  customer_id UUID NOT NULL REFERENCES public.users(id),
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id),
  driver_id UUID NULL REFERENCES public.users(id),
  status TEXT NOT NULL DEFAULT 'CREATED' CHECK (
    status IN (
      'CREATED',
      'PAID_ESCROW',
      'CONFIRMED',
      'DRIVER_ASSIGNED',
      'DRIVER_AT_RESTAURANT',
      'QR_SCANNED_PAID',
      'OUT_FOR_DELIVERY',
      'DELIVERED',
      'CANCELLED_FREE',
      'CANCELLED_POST_ACCEPT'
    )
  ),
  delivery_address TEXT NOT NULL,
  delivery_lat DOUBLE PRECISION NOT NULL CHECK (delivery_lat BETWEEN -90 AND 90),
  delivery_lng DOUBLE PRECISION NOT NULL CHECK (delivery_lng BETWEEN -180 AND 180),
  distance_meters INTEGER NOT NULL CHECK (distance_meters >= 0),
  food_subtotal_paise INTEGER NOT NULL CHECK (food_subtotal_paise > 0),
  delivery_fee_paise INTEGER NOT NULL CHECK (delivery_fee_paise >= 0),
  platform_fee_paise INTEGER NOT NULL CHECK (platform_fee_paise >= 0),
  wallet_used_paise INTEGER NOT NULL DEFAULT 0 CHECK (wallet_used_paise >= 0),
  upi_paid_paise INTEGER NOT NULL DEFAULT 0 CHECK (upi_paid_paise >= 0),
  total_paise INTEGER NOT NULL CHECK (
    total_paise > 0
    AND total_paise = food_subtotal_paise + delivery_fee_paise + platform_fee_paise
  ),
  delivery_otp TEXT,
  qr_scanned_at TIMESTAMPTZ,
  merchant_deadline_at TIMESTAMPTZ,
  cancel_stage TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_orders_updated_at
  BEFORE UPDATE ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 6. wallet_ledger (immutable double-entry ledger)
-- -----------------------------------------------------------------------------
CREATE TABLE public.wallet_ledger (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  wallet_id UUID NOT NULL REFERENCES public.wallet_accounts(id),
  order_id UUID NULL REFERENCES public.orders(id),
  entry_type TEXT NOT NULL CHECK (
    entry_type IN (
      'CREDIT',
      'DEBIT',
      'HOLD',
      'RELEASE',
      'TRAVEL_COMP',
      'DRIVER_EARNING'
    )
  ),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  balance_after_paise INTEGER NOT NULL CHECK (balance_after_paise >= 0),
  note TEXT,
  idempotency_key TEXT UNIQUE NOT NULL CHECK (btrim(idempotency_key) <> ''),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_wallet_ledger_immutable
  BEFORE UPDATE OR DELETE ON public.wallet_ledger
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_wallet_ledger_mutation();

-- -----------------------------------------------------------------------------
-- 7. order_items
-- -----------------------------------------------------------------------------
CREATE TABLE public.order_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  menu_item_id UUID NOT NULL REFERENCES public.menu_items(id),
  item_name_snapshot TEXT NOT NULL,
  qty INTEGER NOT NULL CHECK (qty > 0),
  unit_price_paise INTEGER NOT NULL CHECK (unit_price_paise > 0)
);

-- -----------------------------------------------------------------------------
-- 8. payout_transfers
-- -----------------------------------------------------------------------------
CREATE TABLE public.payout_transfers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.orders(id),
  recipient_type TEXT NOT NULL CHECK (recipient_type IN ('RESTAURANT', 'DRIVER')),
  recipient_id UUID NOT NULL,
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  pg_transfer_ref TEXT,
  status TEXT NOT NULL DEFAULT 'INITIATED'
    CHECK (status IN ('INITIATED', 'SUCCESS', 'RETRY', 'FAILED', 'MANUAL_PAID')),
  retry_count INTEGER NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  last_error TEXT,
  idempotency_key TEXT UNIQUE NOT NULL CHECK (btrim(idempotency_key) <> ''),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_payout_transfers_updated_at
  BEFORE UPDATE ON public.payout_transfers
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 9. driver_profiles
-- -----------------------------------------------------------------------------
CREATE TABLE public.driver_profiles (
  user_id UUID PRIMARY KEY REFERENCES public.users(id),
  vehicle_number TEXT,
  is_online BOOLEAN NOT NULL DEFAULT false,
  current_lat DOUBLE PRECISION CHECK (current_lat IS NULL OR current_lat BETWEEN -90 AND 90),
  current_lng DOUBLE PRECISION CHECK (current_lng IS NULL OR current_lng BETWEEN -180 AND 180),
  last_ping_at TIMESTAMPTZ,
  pg_beneficiary_id TEXT
);

-- -----------------------------------------------------------------------------
-- Indexes for foreign keys and high-frequency lookups
-- -----------------------------------------------------------------------------
CREATE INDEX idx_restaurants_owner_user_id ON public.restaurants(owner_user_id);
CREATE INDEX idx_menu_items_restaurant_id ON public.menu_items(restaurant_id);
CREATE INDEX idx_wallet_ledger_wallet_created ON public.wallet_ledger(wallet_id, created_at DESC);
CREATE INDEX idx_wallet_ledger_order_id ON public.wallet_ledger(order_id);
CREATE INDEX idx_orders_customer_created ON public.orders(customer_id, created_at DESC);
CREATE INDEX idx_orders_restaurant_status ON public.orders(restaurant_id, status);
CREATE INDEX idx_orders_driver_status ON public.orders(driver_id, status);
CREATE INDEX idx_orders_open_driver_jobs
  ON public.orders(status, created_at ASC)
  WHERE status = 'CONFIRMED' AND driver_id IS NULL;
CREATE INDEX idx_order_items_order_id ON public.order_items(order_id);
CREATE INDEX idx_payout_transfers_order_id ON public.payout_transfers(order_id);
CREATE INDEX idx_payout_transfers_recipient ON public.payout_transfers(recipient_type, recipient_id);
