-- =============================================================================
-- Food Direct — Phase 27: Archive & Void 3 Confirmed Pre-Launch Synthetic Test
-- Orders (FD-Y256Q2, FD-7PQXL4, FD-6QKNW5 — Dec 27, 2026)
-- Zero external payouts moved; pg_transfer_ref stays NULL; wallet_ledger untouched.
-- Naresh Pani Puri (FD-2V6Y8A) is NOT touched.
-- =============================================================================

-- 1. Add soft-archive flags to public.orders so test/synthetic orders stay
--    auditable in the database while excluded from financial reconciliation.
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS is_test_archived BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS test_archive_reason TEXT NULL;

-- 2. Expand payout_transfers status CHECK to include 'VOIDED'.
ALTER TABLE public.payout_transfers
  DROP CONSTRAINT IF EXISTS payout_transfers_status_check;

ALTER TABLE public.payout_transfers
  ADD CONSTRAINT payout_transfers_status_check
  CHECK (status IN ('INITIATED', 'SUCCESS', 'RETRY', 'FAILED', 'MANUAL_PAID', 'VOIDED'));

-- 3. Archive ONLY the 3 verified Dec 27, 2026 synthetic test orders.
UPDATE public.orders
SET
  is_test_archived = true,
  test_archive_reason = 'Pre-launch synthetic test order (Dec 27, 2026: test_archived customer + Pilot Rider; zero external payout)'
WHERE order_code IN ('FD-Y256Q2', 'FD-7PQXL4', 'FD-6QKNW5')
  AND customer_id = '1a81e16c-6564-4544-ad08-df6086c467ab'
  AND driver_id = '33333333-3333-4333-8333-333333333333'
  AND restaurant_id = 'a1111111-1111-4111-8111-111111111101';

-- 4. Void ONLY their 3 FAILED payout_transfers rows (no UTR fabricated).
UPDATE public.payout_transfers
SET
  status = 'VOIDED',
  last_error = NULL,
  overridden_at = now(),
  override_note = 'Voided pre-launch synthetic test order (Dec 27, 2026; zero external payout moved; no UTR)'
WHERE order_id IN (
    SELECT id FROM public.orders
    WHERE order_code IN ('FD-Y256Q2', 'FD-7PQXL4', 'FD-6QKNW5')
      AND customer_id = '1a81e16c-6564-4544-ad08-df6086c467ab'
      AND driver_id = '33333333-3333-4333-8333-333333333333'
      AND restaurant_id = 'a1111111-1111-4111-8111-111111111101'
  )
  AND status = 'FAILED'
  AND pg_transfer_ref IS NULL;

-- 5. Close the 1 stale OPEN test support ticket on FD-Y256Q2.
UPDATE public.support_tickets
SET
  status = 'FORCE_CLOSED',
  resolved_at = now()
WHERE id = '0f9dc53c-24fa-4035-a444-2a6c721a5d2c'
  AND status = 'OPEN';
