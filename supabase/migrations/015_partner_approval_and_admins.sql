-- =============================================================================
-- Food Direct — Migration 015: Partner Approval Gating, Default Super Admin,
-- Admin Invites, & Private Partner Documents Storage
--
-- Compatible with Migration 014 (014_lock_profile_phone_updates.sql).
-- IMPORTANT: Does NOT auto-approve existing partner accounts. See the
-- commented SQL snippet at the bottom to manually approve test accounts later.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Extend public.users with email, independent partner approval statuses,
--    rejection reasons, and admin_role
-- -----------------------------------------------------------------------------
ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS email TEXT NULL,
  ADD COLUMN IF NOT EXISTS driver_status TEXT NOT NULL DEFAULT 'NOT_APPLIED',
  ADD COLUMN IF NOT EXISTS driver_rejection_reason TEXT NULL,
  ADD COLUMN IF NOT EXISTS merchant_status TEXT NOT NULL DEFAULT 'NOT_APPLIED',
  ADD COLUMN IF NOT EXISTS merchant_rejection_reason TEXT NULL,
  ADD COLUMN IF NOT EXISTS admin_role TEXT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'users_driver_status_check'
      AND conrelid = 'public.users'::regclass
  ) THEN
    ALTER TABLE public.users
      ADD CONSTRAINT users_driver_status_check
      CHECK (driver_status IN ('NOT_APPLIED', 'PENDING', 'APPROVED', 'REJECTED', 'SUSPENDED'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'users_merchant_status_check'
      AND conrelid = 'public.users'::regclass
  ) THEN
    ALTER TABLE public.users
      ADD CONSTRAINT users_merchant_status_check
      CHECK (merchant_status IN ('NOT_APPLIED', 'PENDING', 'APPROVED', 'REJECTED', 'SUSPENDED'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'users_admin_role_check'
      AND conrelid = 'public.users'::regclass
  ) THEN
    ALTER TABLE public.users
      ADD CONSTRAINT users_admin_role_check
      CHECK (admin_role IS NULL OR admin_role IN ('ADMIN', 'SUPER_ADMIN'));
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS idx_users_email_lower
  ON public.users (lower(email))
  WHERE email IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_users_driver_status
  ON public.users (driver_status)
  WHERE driver_status <> 'NOT_APPLIED';

CREATE INDEX IF NOT EXISTS idx_users_merchant_status
  ON public.users (merchant_status)
  WHERE merchant_status <> 'NOT_APPLIED';

CREATE INDEX IF NOT EXISTS idx_users_admin_role
  ON public.users (admin_role)
  WHERE admin_role IS NOT NULL;

-- Safe, idempotent Super Admin promotion if the account already exists.
-- Pre-existing role='admin' users without admin_role are marked 'ADMIN' (never
-- downgraded or deleted). Partner accounts remain NOT_APPLIED by default.
DO $$
DECLARE
  v_super_email TEXT := '2200032124cseh@gmail.com';
  v_auth_id UUID;
BEGIN
  UPDATE public.users
  SET email = v_super_email,
      role = 'admin',
      admin_role = 'SUPER_ADMIN'
  WHERE lower(coalesce(email, '')) = v_super_email
     OR lower(coalesce(phone, '')) = v_super_email;

  IF to_regclass('auth.users') IS NOT NULL THEN
    SELECT id INTO v_auth_id
    FROM auth.users
    WHERE lower(coalesce(email, '')) = v_super_email
      AND (email_confirmed_at IS NOT NULL OR confirmed_at IS NOT NULL)
    LIMIT 1;

    IF v_auth_id IS NOT NULL THEN
      UPDATE public.users
      SET email = v_super_email,
          role = 'admin',
          admin_role = 'SUPER_ADMIN'
      WHERE id = v_auth_id;
    END IF;
  END IF;

  UPDATE public.users
  SET admin_role = 'ADMIN'
  WHERE role = 'admin'
    AND admin_role IS NULL;
END;
$$;

-- -----------------------------------------------------------------------------
-- 2. public.partner_applications (independent DRIVER / MERCHANT applications)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.partner_applications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  partner_type TEXT NOT NULL CHECK (partner_type IN ('DRIVER', 'MERCHANT')),
  status TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('NOT_APPLIED', 'PENDING', 'APPROVED', 'REJECTED', 'SUSPENDED')),
  rejection_reason TEXT NULL,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  reviewed_at TIMESTAMPTZ NULL,
  reviewed_by UUID NULL REFERENCES public.users(id) ON DELETE SET NULL,
  documents_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT partner_applications_user_type_unique UNIQUE (user_id, partner_type)
);

CREATE INDEX IF NOT EXISTS idx_partner_applications_type_status_submitted
  ON public.partner_applications (partner_type, status, submitted_at DESC);

CREATE INDEX IF NOT EXISTS idx_partner_applications_user_id
  ON public.partner_applications (user_id);

DROP TRIGGER IF EXISTS trg_partner_applications_updated_at ON public.partner_applications;
CREATE TRIGGER trg_partner_applications_updated_at
  BEFORE UPDATE ON public.partner_applications
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.partner_applications ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.partner_applications FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.partner_applications TO authenticated;
GRANT ALL ON TABLE public.partner_applications TO service_role;

DROP POLICY IF EXISTS "partner_applications_select_own" ON public.partner_applications;
CREATE POLICY "partner_applications_select_own"
  ON public.partner_applications FOR SELECT
  TO authenticated
  USING (user_id = (select auth.uid()));

-- -----------------------------------------------------------------------------
-- 3. public.admin_invites (SUPER_ADMIN-managed pre-invites by email)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.admin_invites (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE
    CHECK (email = lower(btrim(email)) AND position('@' IN email) > 1),
  admin_role TEXT NOT NULL DEFAULT 'ADMIN' CHECK (admin_role IN ('ADMIN')),
  invited_by UUID NULL REFERENCES public.users(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'ACCEPTED', 'REVOKED')),
  accepted_user_id UUID NULL REFERENCES public.users(id) ON DELETE SET NULL,
  accepted_at TIMESTAMPTZ NULL,
  revoked_at TIMESTAMPTZ NULL,
  revoked_by UUID NULL REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_admin_invites_status
  ON public.admin_invites (status, created_at DESC);

ALTER TABLE public.admin_invites ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.admin_invites FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.admin_invites TO service_role;

DROP TRIGGER IF EXISTS trg_admin_invites_updated_at ON public.admin_invites;
CREATE TRIGGER trg_admin_invites_updated_at
  BEFORE UPDATE ON public.admin_invites
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 4. Harden public.users privileges & triggers (compatible with Migration 014)
-- -----------------------------------------------------------------------------
REVOKE INSERT, UPDATE, DELETE ON TABLE public.users FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.users TO authenticated;
GRANT UPDATE (full_name) ON TABLE public.users TO authenticated;
GRANT ALL ON TABLE public.users TO service_role;

DROP POLICY IF EXISTS "users_update_own_name" ON public.users;
CREATE POLICY "users_update_own_name"
  ON public.users FOR UPDATE
  TO authenticated
  USING (id = (select auth.uid()))
  WITH CHECK (id = (select auth.uid()));

CREATE OR REPLACE FUNCTION public.guard_users_immutable_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_jwt_role TEXT := coalesce(current_setting('request.jwt.claim.role', true), '');
BEGIN
  IF v_jwt_role IN ('authenticated', 'anon') THEN
    IF NEW.phone IS DISTINCT FROM OLD.phone
      OR NEW.email IS DISTINCT FROM OLD.email
      OR NEW.phone_verified IS DISTINCT FROM OLD.phone_verified
      OR NEW.phone_verified_at IS DISTINCT FROM OLD.phone_verified_at
      OR NEW.role IS DISTINCT FROM OLD.role
      OR NEW.is_active IS DISTINCT FROM OLD.is_active
      OR NEW.driver_status IS DISTINCT FROM OLD.driver_status
      OR NEW.driver_rejection_reason IS DISTINCT FROM OLD.driver_rejection_reason
      OR NEW.merchant_status IS DISTINCT FROM OLD.merchant_status
      OR NEW.merchant_rejection_reason IS DISTINCT FROM OLD.merchant_rejection_reason
      OR NEW.admin_role IS DISTINCT FROM OLD.admin_role
      OR NEW.id IS DISTINCT FROM OLD.id
      OR NEW.created_at IS DISTINCT FROM OLD.created_at
    THEN
      RAISE EXCEPTION 'PHONE_AND_ACCOUNT_FIELDS_IMMUTABLE: Only full_name can be updated by users.';
    END IF;

    NEW.full_name := btrim(NEW.full_name);
    IF NEW.full_name IS NULL
      OR char_length(NEW.full_name) < 2
      OR char_length(NEW.full_name) > 80
    THEN
      RAISE EXCEPTION 'INVALID_FULL_NAME: Name must be between 2 and 80 characters.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_users_guard_immutable_fields ON public.users;
CREATE TRIGGER trg_users_guard_immutable_fields
  BEFORE UPDATE ON public.users
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_users_immutable_fields();

-- Prevent deleting, downgrading, or deactivating SUPER_ADMIN via any role
CREATE OR REPLACE FUNCTION public.guard_super_admin_protection()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.admin_role = 'SUPER_ADMIN' THEN
      RAISE EXCEPTION 'SUPER_ADMIN_PROTECTED: Super Admin account cannot be deleted.';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.admin_role = 'SUPER_ADMIN' THEN
      IF NEW.admin_role IS DISTINCT FROM 'SUPER_ADMIN'
        OR NEW.is_active = false
        OR NEW.role IS DISTINCT FROM 'admin'
      THEN
        RAISE EXCEPTION 'SUPER_ADMIN_PROTECTED: Super Admin account cannot be downgraded or deactivated.';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_users_protect_super_admin ON public.users;
CREATE TRIGGER trg_users_protect_super_admin
  BEFORE UPDATE OR DELETE ON public.users
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_super_admin_protection();

-- -----------------------------------------------------------------------------
-- 5. Private Supabase Storage bucket: partner-documents
--    Applicants can upload/read ONLY their own `<auth.uid()>/...` folder.
--    No public access; admins read ONLY via short-lived backend signed URLs.
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'storage' AND table_name = 'buckets'
  ) THEN
    INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    VALUES (
      'partner-documents',
      'partner-documents',
      false,
      5242880,
      ARRAY['image/jpeg', 'image/png', 'image/webp', 'application/pdf']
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
    DROP POLICY IF EXISTS "partner_docs_select_own" ON storage.objects;
    DROP POLICY IF EXISTS "partner_docs_insert_own" ON storage.objects;
    DROP POLICY IF EXISTS "partner_docs_update_own" ON storage.objects;

    CREATE POLICY "partner_docs_select_own"
      ON storage.objects FOR SELECT
      TO authenticated
      USING (
        bucket_id = 'partner-documents'
        AND (storage.foldername(name))[1] = (select auth.uid())::text
      );

    CREATE POLICY "partner_docs_insert_own"
      ON storage.objects FOR INSERT
      TO authenticated
      WITH CHECK (
        bucket_id = 'partner-documents'
        AND (storage.foldername(name))[1] = (select auth.uid())::text
      );

    CREATE POLICY "partner_docs_update_own"
      ON storage.objects FOR UPDATE
      TO authenticated
      USING (
        bucket_id = 'partner-documents'
        AND (storage.foldername(name))[1] = (select auth.uid())::text
      )
      WITH CHECK (
        bucket_id = 'partner-documents'
        AND (storage.foldername(name))[1] = (select auth.uid())::text
      );
  END IF;
END;
$$;

-- =============================================================================
-- OPTIONAL MANUAL SQL SNIPPET (NOT EXECUTED — uncomment to manually approve
-- specific pilot/test partner accounts in Supabase SQL Editor later):
--
-- UPDATE public.users
-- SET driver_status = 'APPROVED',
--     driver_rejection_reason = NULL
-- WHERE phone = '+919000000003';
--
-- UPDATE public.users
-- SET merchant_status = 'APPROVED',
--     merchant_rejection_reason = NULL
-- WHERE phone IN ('+919000000004', '+919000000005', '+919000000006');
-- =============================================================================
