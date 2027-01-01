-- =============================================================================
-- Food Direct — Phase 20: PayU Source Refund Processing Status
-- Adds PROCESSING_PAYU and FAILED statuses plus payu_request_id tracking
-- so initiated PayU refunds are NOT prematurely marked PAID before confirmation.
-- Preserves existing rows and Migration 019 column-level restrictions.
-- =============================================================================

ALTER TABLE public.withdrawal_requests
  ADD COLUMN IF NOT EXISTS payu_request_id TEXT NULL;

ALTER TABLE public.withdrawal_requests
  DROP CONSTRAINT IF EXISTS withdrawal_requests_status_check;

ALTER TABLE public.withdrawal_requests
  ADD CONSTRAINT withdrawal_requests_status_check CHECK (
    status IN (
      'PENDING',
      'APPROVED_PROCESSING',
      'PROCESSING_PAYU',
      'PAID',
      'FAILED',
      'REJECTED',
      'CANCELLED'
    )
  );

DROP INDEX IF EXISTS public.idx_withdrawal_requests_one_active_per_user;
CREATE UNIQUE INDEX idx_withdrawal_requests_one_active_per_user
  ON public.withdrawal_requests (user_id)
  WHERE status IN ('PENDING', 'APPROVED_PROCESSING', 'PROCESSING_PAYU');

CREATE INDEX IF NOT EXISTS idx_withdrawal_requests_payu_request_id
  ON public.withdrawal_requests (payu_request_id)
  WHERE payu_request_id IS NOT NULL;

GRANT SELECT (payu_request_id) ON public.withdrawal_requests TO authenticated;
