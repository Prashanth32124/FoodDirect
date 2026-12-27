-- Audit Batch 2: True server-side idempotency for customer order creation.
-- Adds nullable client_idempotency_key scoped per customer so duplicate submits
-- (double-clicks, flaky retries) return the existing order instead of creating
-- a duplicate or re-debiting refund credits.

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS client_idempotency_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_customer_idempotency
  ON public.orders (customer_id, client_idempotency_key)
  WHERE client_idempotency_key IS NOT NULL;
