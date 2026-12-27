-- =============================================================================
-- Food Direct — Migration 011: 2-Photo Delivery Verification, Single-Tick OTP
-- Handover, Automated Refund Policy Engine, Support Triage & Ordering Hours
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Extend public.orders with 2-Photo Verification, OTP Gate & Dispute Columns
-- -----------------------------------------------------------------------------
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS pickup_bill_photo_url TEXT NULL,
  ADD COLUMN IF NOT EXISTS pickup_photo_meta JSONB NULL,
  ADD COLUMN IF NOT EXISTS handover_photo_url TEXT NULL,
  ADD COLUMN IF NOT EXISTS handover_photo_meta JSONB NULL,
  ADD COLUMN IF NOT EXISTS dispute_open_bag_photo_url TEXT NULL,
  ADD COLUMN IF NOT EXISTS dispute_open_bag_photo_meta JSONB NULL,
  ADD COLUMN IF NOT EXISTS all_items_confirmed BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS handover_mode TEXT NULL,
  ADD COLUMN IF NOT EXISTS otp_unlocked_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS otp_verified_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS doorstep_dispute_json JSONB NULL,
  ADD COLUMN IF NOT EXISTS accepted_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS driver_assigned_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS deadlock_escalated_at TIMESTAMPTZ NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'orders_handover_mode_check'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_handover_mode_check
      CHECK (
        handover_mode IS NULL OR handover_mode IN (
          'ALL_ITEMS_CONFIRMED',
          'DOORSTEP_ISSUE_OTP',
          'GATE_DROP_WAIVED',
          'ADMIN_FORCE_CLOSED'
        )
      );
  END IF;
END;
$$;

-- -----------------------------------------------------------------------------
-- 2. Extend public.order_delivery_otps with otp_type
-- -----------------------------------------------------------------------------
ALTER TABLE public.order_delivery_otps
  ADD COLUMN IF NOT EXISTS otp_type TEXT NOT NULL DEFAULT 'DELIVERY';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'order_delivery_otps_otp_type_check'
      AND conrelid = 'public.order_delivery_otps'::regclass
  ) THEN
    ALTER TABLE public.order_delivery_otps
      ADD CONSTRAINT order_delivery_otps_otp_type_check
      CHECK (otp_type IN ('DELIVERY', 'ISSUE', 'RETURN'));
  END IF;
END;
$$;

-- -----------------------------------------------------------------------------
-- 3. public.refund_tickets (Automated Refund & Liability Engine)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.refund_tickets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES public.users(id),
  issue_type TEXT NOT NULL,
  refund_amount_paise INTEGER NOT NULL DEFAULT 0 CHECK (refund_amount_paise >= 0),
  destination TEXT NOT NULL DEFAULT 'WALLET'
    CHECK (destination IN ('WALLET', 'ORIGINAL_SOURCE')),
  status TEXT NOT NULL DEFAULT 'ISSUE_LOGGED'
    CHECK (status IN ('ISSUE_LOGGED', 'APPROVED', 'INITIATED', 'CREDITED', 'REJECTED')),
  rrn_number TEXT NULL,
  fault_party TEXT NULL
    CHECK (fault_party IS NULL OR fault_party IN ('RESTAURANT', 'RIDER', 'PLATFORM', 'CUSTOMER')),
  claim_photo_url TEXT NULL,
  claim_photo_meta JSONB NULL,
  priority INTEGER NOT NULL DEFAULT 2 CHECK (priority IN (1, 2, 3)),
  notes TEXT NULL,
  affected_items_json JSONB NULL,
  refund_idempotency_key TEXT UNIQUE NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ NULL
);

CREATE INDEX IF NOT EXISTS idx_refund_tickets_order_created
  ON public.refund_tickets(order_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_refund_tickets_customer_created
  ON public.refund_tickets(customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_refund_tickets_status_priority
  ON public.refund_tickets(status, priority, created_at DESC);

DROP TRIGGER IF EXISTS trg_refund_tickets_updated_at ON public.refund_tickets;
CREATE TRIGGER trg_refund_tickets_updated_at
  BEFORE UPDATE ON public.refund_tickets
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.refund_tickets ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "refund_tickets_select_own" ON public.refund_tickets;
CREATE POLICY "refund_tickets_select_own"
  ON public.refund_tickets FOR SELECT
  TO authenticated
  USING (customer_id = (select auth.uid()));

GRANT SELECT ON TABLE public.refund_tickets TO authenticated;
GRANT ALL ON TABLE public.refund_tickets TO service_role;

-- -----------------------------------------------------------------------------
-- 4. public.support_tickets (Support Triage & OTP Deadlock Alerts)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.support_tickets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.users(id),
  reporter_role TEXT NOT NULL
    CHECK (reporter_role IN ('customer', 'driver', 'merchant', 'admin')),
  category TEXT NOT NULL
    CHECK (category IN (
      'LIVE_DELAY',
      'DELIVERED_NOT_RECEIVED',
      'MISSING_WRONG_ITEM',
      'FOOD_QUALITY',
      'PAYMENT_REFUND',
      'CANCEL_ORDER',
      'OTP_DEADLOCK',
      'OTHER'
    )),
  priority INTEGER NOT NULL DEFAULT 2 CHECK (priority IN (1, 2, 3)),
  status TEXT NOT NULL DEFAULT 'OPEN'
    CHECK (status IN ('OPEN', 'IN_PROGRESS', 'RESOLVED', 'FORCE_CLOSED')),
  summary TEXT NOT NULL,
  metadata_json JSONB NULL,
  refund_ticket_id UUID NULL REFERENCES public.refund_tickets(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ NULL,
  resolved_by UUID NULL REFERENCES public.users(id)
);

CREATE INDEX IF NOT EXISTS idx_support_tickets_order_created
  ON public.support_tickets(order_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_support_tickets_user_created
  ON public.support_tickets(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_support_tickets_status_priority
  ON public.support_tickets(status, priority, created_at DESC);

DROP TRIGGER IF EXISTS trg_support_tickets_updated_at ON public.support_tickets;
CREATE TRIGGER trg_support_tickets_updated_at
  BEFORE UPDATE ON public.support_tickets
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.support_tickets ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "support_tickets_select_own" ON public.support_tickets;
CREATE POLICY "support_tickets_select_own"
  ON public.support_tickets FOR SELECT
  TO authenticated
  USING (user_id = (select auth.uid()));

GRANT SELECT ON TABLE public.support_tickets TO authenticated;
GRANT ALL ON TABLE public.support_tickets TO service_role;

-- -----------------------------------------------------------------------------
-- 5. public.platform_settings (Global Support Operating Hours Guardrail)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.platform_settings (
  id TEXT PRIMARY KEY DEFAULT 'global' CHECK (id = 'global'),
  support_open_time TEXT NOT NULL DEFAULT '07:00',
  support_close_time TEXT NOT NULL DEFAULT '23:00',
  checkout_cutoff_mins_before_close INTEGER NOT NULL DEFAULT 30
    CHECK (checkout_cutoff_mins_before_close BETWEEN 0 AND 180),
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  ordering_paused_override BOOLEAN NOT NULL DEFAULT false,
  updated_by UUID NULL REFERENCES public.users(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_platform_settings_updated_at ON public.platform_settings;
CREATE TRIGGER trg_platform_settings_updated_at
  BEFORE UPDATE ON public.platform_settings
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

INSERT INTO public.platform_settings (
  id,
  support_open_time,
  support_close_time,
  checkout_cutoff_mins_before_close,
  timezone,
  ordering_paused_override
)
VALUES ('global', '07:00', '23:00', 30, 'Asia/Kolkata', false)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.platform_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "platform_settings_select_all" ON public.platform_settings;
CREATE POLICY "platform_settings_select_all"
  ON public.platform_settings FOR SELECT
  TO anon, authenticated
  USING (true);

GRANT SELECT ON TABLE public.platform_settings TO anon, authenticated;
GRANT ALL ON TABLE public.platform_settings TO service_role;

-- -----------------------------------------------------------------------------
-- 6. Supabase Storage bucket: delivery-evidence (PRIVATE; signed URLs via server)
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'storage' AND table_name = 'buckets'
  ) THEN
    INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    VALUES (
      'delivery-evidence',
      'delivery-evidence',
      false,
      1048576,
      ARRAY['image/jpeg', 'image/png', 'image/webp']
    )
    ON CONFLICT (id) DO UPDATE
      SET public = false,
          file_size_limit = EXCLUDED.file_size_limit,
          allowed_mime_types = EXCLUDED.allowed_mime_types;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'storage' AND table_name = 'objects'
  ) THEN
    DROP POLICY IF EXISTS "delivery_evidence_service_role_only" ON storage.objects;
    DROP POLICY IF EXISTS "delivery_evidence_deny_clients" ON storage.objects;
    CREATE POLICY "delivery_evidence_deny_clients"
      ON storage.objects
      AS RESTRICTIVE
      FOR ALL
      TO anon, authenticated
      USING (bucket_id <> 'delivery-evidence')
      WITH CHECK (bucket_id <> 'delivery-evidence');
  END IF;
END;
$$;

-- Add new tables to Supabase Realtime publication when present
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'refund_tickets'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.refund_tickets;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'support_tickets'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.support_tickets;
    END IF;
  END IF;
END;
$$;
