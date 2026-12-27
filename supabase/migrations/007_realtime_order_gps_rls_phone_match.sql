-- Update private Supabase Realtime Broadcast RLS policy so seeded Phone OTP
-- accounts (where auth.users.id differs from public.users.id) also match by
-- canonical 10-digit phone number from the verified JWT.

DROP POLICY IF EXISTS "order_gps_broadcast_select" ON realtime.messages;

CREATE POLICY "order_gps_broadcast_select"
  ON realtime.messages
  FOR SELECT
  TO authenticated
  USING (
    realtime.messages.extension = 'broadcast'
    AND realtime.topic() LIKE 'order-gps:%'
    AND split_part(realtime.topic(), ':', 2) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    AND (
      EXISTS (
        SELECT 1
        FROM public.users u
        WHERE (
            u.id = (select auth.uid())
            OR (
              NULLIF(regexp_replace(COALESCE((select auth.jwt()) ->> 'phone', ''), '\D', '', 'g'), '') IS NOT NULL
              AND RIGHT(regexp_replace(COALESCE(u.phone, ''), '\D', '', 'g'), 10)
                  = RIGHT(regexp_replace(COALESCE((select auth.jwt()) ->> 'phone', ''), '\D', '', 'g'), 10)
            )
          )
          AND u.role = 'admin'
          AND u.is_active = true
      )
      OR EXISTS (
        SELECT 1
        FROM public.orders o
        WHERE o.id = split_part(realtime.topic(), ':', 2)::uuid
          AND o.driver_id IS NOT NULL
          AND o.status IN (
            'DRIVER_ASSIGNED',
            'DRIVER_AT_RESTAURANT',
            'QR_SCANNED_PAID',
            'OUT_FOR_DELIVERY'
          )
          AND (
            o.customer_id = (select auth.uid())
            OR EXISTS (
              SELECT 1
              FROM public.users cu
              WHERE cu.id = o.customer_id
                AND cu.is_active = true
                AND NULLIF(regexp_replace(COALESCE((select auth.jwt()) ->> 'phone', ''), '\D', '', 'g'), '') IS NOT NULL
                AND RIGHT(regexp_replace(COALESCE(cu.phone, ''), '\D', '', 'g'), 10)
                    = RIGHT(regexp_replace(COALESCE((select auth.jwt()) ->> 'phone', ''), '\D', '', 'g'), 10)
            )
          )
      )
    )
  );
