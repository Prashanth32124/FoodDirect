-- Restrict private Supabase Realtime Broadcast channel `order-gps:<order_id>`
-- so only the owning customer (while the order is actively assigned pre-delivery)
-- or an active admin can subscribe to live driver GPS broadcasts.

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
        WHERE u.id = (select auth.uid())
          AND u.role = 'admin'
          AND u.is_active = true
      )
      OR EXISTS (
        SELECT 1
        FROM public.orders o
        WHERE o.id = split_part(realtime.topic(), ':', 2)::uuid
          AND o.customer_id = (select auth.uid())
          AND o.driver_id IS NOT NULL
          AND o.status IN (
            'DRIVER_ASSIGNED',
            'DRIVER_AT_RESTAURANT',
            'QR_SCANNED_PAID',
            'OUT_FOR_DELIVERY'
          )
      )
    )
  );
