-- =============================================================================
-- Food Direct — Phase 21: Refund Stepper & Double-Debit Hold Capture Guard
-- Adds hold_already_captured so rows already debited by the legacy flow
-- (like Vikram's FD-FPGKRU / PayU request_id 24285949262) can NEVER be
-- double-debited when PayU later confirms SUCCESS.
-- =============================================================================

ALTER TABLE public.withdrawal_requests
  ADD COLUMN IF NOT EXISTS hold_already_captured BOOLEAN NOT NULL DEFAULT false;

GRANT SELECT (hold_already_captured) ON public.withdrawal_requests TO authenticated;

-- Fix Vikram's prematurely-"PAID" source refund row safely (hold already captured at 07:19:55Z)
UPDATE public.withdrawal_requests
SET status = 'PROCESSING_PAYU',
    payu_request_id = '24285949262',
    hold_already_captured = true
WHERE id = '46b038a9-62ba-465e-9a3f-2d8d06da1877'
  AND utr_or_ref = '24285949262'
  AND status = 'PAID';
