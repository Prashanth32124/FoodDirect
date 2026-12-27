-- =============================================================================
-- Food Direct — GST-Inclusive Pricing & Section 9(5) Accounting Columns
-- All monetary columns remain STRICT INTEGER PAISE (zero floating-point math).
-- =============================================================================

-- 1. Orders: split base vs 5% GST for food & delivery
--    food_subtotal_paise = food_base_paise + food_gst_paise (inclusive Items Total)
--    delivery_fee_paise  = delivery_base_paise + delivery_gst_paise (inclusive Delivery Fee)
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS food_base_paise INTEGER NOT NULL DEFAULT 0 CHECK (food_base_paise >= 0),
  ADD COLUMN IF NOT EXISTS food_gst_paise INTEGER NOT NULL DEFAULT 0 CHECK (food_gst_paise >= 0),
  ADD COLUMN IF NOT EXISTS delivery_base_paise INTEGER NOT NULL DEFAULT 0 CHECK (delivery_base_paise >= 0),
  ADD COLUMN IF NOT EXISTS delivery_gst_paise INTEGER NOT NULL DEFAULT 0 CHECK (delivery_gst_paise >= 0);

-- Backfill existing pre-GST rows cleanly so existing invariants hold
UPDATE public.orders
SET
  food_base_paise = food_subtotal_paise,
  food_gst_paise = 0,
  delivery_base_paise = delivery_fee_paise,
  delivery_gst_paise = 0
WHERE food_base_paise = 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'orders_food_base_positive'
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_food_base_positive CHECK (food_base_paise > 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'orders_food_gst_sum'
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_food_gst_sum CHECK (food_subtotal_paise = food_base_paise + food_gst_paise);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'orders_delivery_gst_sum'
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_delivery_gst_sum CHECK (delivery_fee_paise = delivery_base_paise + delivery_gst_paise);
  END IF;
END
$$;

-- 2. Order Items: split base vs 5% GST per unit
--    unit_price_paise = unit_base_price_paise + unit_gst_paise (inclusive display unit price)
ALTER TABLE public.order_items
  ADD COLUMN IF NOT EXISTS unit_base_price_paise INTEGER NOT NULL DEFAULT 0 CHECK (unit_base_price_paise >= 0),
  ADD COLUMN IF NOT EXISTS unit_gst_paise INTEGER NOT NULL DEFAULT 0 CHECK (unit_gst_paise >= 0);

UPDATE public.order_items
SET
  unit_base_price_paise = unit_price_paise,
  unit_gst_paise = 0
WHERE unit_base_price_paise = 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'order_items_unit_gst_sum'
  ) THEN
    ALTER TABLE public.order_items
      ADD CONSTRAINT order_items_unit_gst_sum CHECK (unit_price_paise = unit_base_price_paise + unit_gst_paise);
  END IF;
END
$$;
