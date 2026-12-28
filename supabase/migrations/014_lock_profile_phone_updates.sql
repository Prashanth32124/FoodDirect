-- =============================================================================
-- Food Direct — Migration 014: Lock Profile Phone Number & Account Columns
--
-- Defense-in-depth: Authenticated users may update ONLY their own full_name
-- (2–80 chars, trimmed). Phone number, WhatsApp verification flags, role,
-- active status, and identifiers remain strictly immutable from client roles.
-- Privileged updates (e.g., WhatsApp webhook verification) continue to flow
-- strictly through Next.js backend routes using service_role.
-- =============================================================================

-- 1. Restrict table privileges to column-level full_name updates for authenticated users
REVOKE INSERT, UPDATE, DELETE ON TABLE public.users FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.users TO authenticated;
GRANT UPDATE (full_name) ON TABLE public.users TO authenticated;
GRANT ALL ON TABLE public.users TO service_role;

-- 2. RLS policy: allow authenticated users to update only their own row
DROP POLICY IF EXISTS "users_update_own_name" ON public.users;
CREATE POLICY "users_update_own_name"
  ON public.users FOR UPDATE
  TO authenticated
  USING (id = (select auth.uid()))
  WITH CHECK (id = (select auth.uid()));

-- 3. Trigger guard: reject any immutable-column changes or invalid names from client roles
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
      OR NEW.phone_verified IS DISTINCT FROM OLD.phone_verified
      OR NEW.phone_verified_at IS DISTINCT FROM OLD.phone_verified_at
      OR NEW.role IS DISTINCT FROM OLD.role
      OR NEW.is_active IS DISTINCT FROM OLD.is_active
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
