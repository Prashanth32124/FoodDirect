-- =============================================================================
-- Food Direct — Migration 016: Exact Doorstep Delivery Address & Pin Fields
--
-- Backward-compatible additive migration on public.orders.
-- Existing historical orders retain NULL for the new columns and continue to
-- render cleanly via delivery_address fallback.
-- Does NOT alter migrations 014 or 015, RLS policies, or existing triggers.
-- =============================================================================

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS house_flat_no TEXT NULL,
  ADD COLUMN IF NOT EXISTS building_street TEXT NULL,
  ADD COLUMN IF NOT EXISTS landmark TEXT NULL,
  ADD COLUMN IF NOT EXISTS area_locality TEXT NULL,
  ADD COLUMN IF NOT EXISTS city TEXT NULL,
  ADD COLUMN IF NOT EXISTS pincode TEXT NULL,
  ADD COLUMN IF NOT EXISTS delivery_accuracy_m DOUBLE PRECISION NULL,
  ADD COLUMN IF NOT EXISTS location_source TEXT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'orders_location_source_check'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_location_source_check
      CHECK (location_source IS NULL OR location_source IN ('GPS', 'MAP_PIN'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'orders_pincode_check'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_pincode_check
      CHECK (pincode IS NULL OR pincode ~ '^[1-9][0-9]{5}$');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'orders_delivery_accuracy_m_check'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_delivery_accuracy_m_check
      CHECK (delivery_accuracy_m IS NULL OR delivery_accuracy_m >= 0);
  END IF;
END;
$$;
