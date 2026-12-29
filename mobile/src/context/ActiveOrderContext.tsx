import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { z } from "zod";

import { useAuth } from "@/context/AuthContext";
import { apiGet } from "@/lib/api";
import { getSupabaseClient } from "@/lib/supabase";

export const ACTIVE_BANNER_STATUSES = new Set([
  "PAID_ESCROW",
  "CONFIRMED",
  "DRIVER_ASSIGNED",
  "DRIVER_AT_RESTAURANT",
  "QR_SCANNED_PAID",
  "OUT_FOR_DELIVERY",
]);

const activeOrderSummarySchema = z.object({
  id: z.string(),
  order_code: z.string(),
  driver_id: z.string().nullable().optional(),
  status: z.string(),
  delivery_lat: z.number().optional(),
  delivery_lng: z.number().optional(),
  distance_meters: z.number().optional(),
  delivery_otp: z.string().nullable().optional(),
  driver_arrived_at: z.string().nullable().optional(),
  driver_name: z.string().nullable().optional(),
  driver_phone: z.string().nullable().optional(),
  created_at: z.string(),
  restaurant: z
    .object({
      id: z.string(),
      name: z.string(),
      area: z.string(),
      lat: z.number().optional(),
      lng: z.number().optional(),
    })
    .nullable(),
});

const ordersListResponseSchema = z.object({
  orders: z.array(activeOrderSummarySchema),
});

export type ActiveBannerOrder = z.infer<typeof activeOrderSummarySchema>;

export interface ActiveDriverLocation {
  lat: number;
  lng: number;
  heading: number | null;
  updated_at: string | null;
  is_stale: boolean;
}

interface ActiveOrderContextValue {
  activeOrder: ActiveBannerOrder | null;
  driverLocation: ActiveDriverLocation | null;
  refreshActiveOrder: () => Promise<void>;
}

const ActiveOrderContext = createContext<ActiveOrderContextValue | null>(null);

function isSupabaseConfigured(): boolean {
  return Boolean(
    process.env.EXPO_PUBLIC_SUPABASE_URL &&
      process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY
  );
}

export function ActiveOrderProvider({ children }: { children: ReactNode }) {
  const { user, isAuthenticated } = useAuth();
  const [activeOrder, setActiveOrder] = useState<ActiveBannerOrder | null>(
    null
  );
  const [driverLocation, setDriverLocation] =
    useState<ActiveDriverLocation | null>(null);

  // Every authenticated user (including approved/pending partners or admins browsing in Customer Mode)
  // should see their active customer order sticky banner.
  const canLoadOrders = isAuthenticated && Boolean(user);

  const refreshActiveOrder = useCallback(async () => {
    if (!canLoadOrders) {
      setActiveOrder(null);
      setDriverLocation(null);
      return;
    }

    try {
      const res = await apiGet("/api/orders", {
        schema: ordersListResponseSchema,
      });
      const nextActive =
        res.orders.find((o) => ACTIVE_BANNER_STATUSES.has(o.status)) ?? null;
      setActiveOrder(nextActive);
      if (!nextActive || !nextActive.driver_id) {
        setDriverLocation(null);
      }
    } catch {
      // Quiet retry on next poll
    }
  }, [canLoadOrders]);

  useEffect(() => {
    if (!canLoadOrders) {
      setActiveOrder(null);
      setDriverLocation(null);
      return;
    }
    void refreshActiveOrder();
  }, [canLoadOrders, refreshActiveOrder]);

  const activeOrderId = activeOrder?.id ?? null;

  // Subscribe to private order-gps:<order_id> broadcast + orders postgres_changes + 12s lightweight fallback poll
  useEffect(() => {
    if (!canLoadOrders || !activeOrderId) return;

    let cancelled = false;
    let pollInFlight = false;

    const pollLocation = async () => {
      if (cancelled || pollInFlight) return;
      pollInFlight = true;
      try {
        const res = await apiGet<{
          status: string;
          driver_id: string | null;
          driver_arrived_at?: string | null;
          driver_location: ActiveDriverLocation | null;
        }>(`/api/orders/${encodeURIComponent(activeOrderId)}/location`);
        if (cancelled) return;

        setDriverLocation(res.driver_location ?? null);

        let needsReload = false;
        setActiveOrder((prev) => {
          if (!prev || prev.id !== activeOrderId) return prev;
          if (!ACTIVE_BANNER_STATUSES.has(res.status)) {
            needsReload = true;
            return null;
          }
          if (
            prev.status !== res.status ||
            (prev.driver_id ?? null) !== (res.driver_id ?? null)
          ) {
            needsReload = true;
          }
          return {
            ...prev,
            status: res.status,
            driver_id: res.driver_id,
            driver_arrived_at:
              res.driver_arrived_at ?? prev.driver_arrived_at ?? null,
          };
        });

        if (needsReload) {
          void refreshActiveOrder();
        }
      } catch {
        // Quiet retry on next poll
      } finally {
        pollInFlight = false;
      }
    };

    void pollLocation();
    const pollInterval = setInterval(() => {
      void pollLocation();
    }, 12_000);

    let cleanupRealtime: (() => void) | undefined;
    if (isSupabaseConfigured()) {
      try {
        const supabase = getSupabaseClient();
        const orderChannel = supabase
          .channel(`banner-order-${activeOrderId}`)
          .on(
            "postgres_changes",
            {
              event: "UPDATE",
              schema: "public",
              table: "orders",
              filter: `id=eq.${activeOrderId}`,
            },
            () => {
              void refreshActiveOrder();
            }
          )
          .subscribe();

        let gpsChannel: ReturnType<typeof supabase.channel> | null = null;
        void (async () => {
          try {
            const { data: sessData } = await supabase.auth.getSession();
            if (cancelled) return;
            if (sessData.session?.access_token) {
              await supabase.realtime.setAuth(sessData.session.access_token);
            }
            if (cancelled) return;
            gpsChannel = supabase
              .channel(`order-gps:${activeOrderId}`, {
                config: { private: true },
              })
              .on(
                "broadcast",
                { event: "driver_location" },
                (msg: { payload?: Record<string, unknown> }) => {
                  const p = msg.payload;
                  if (
                    !p ||
                    typeof p.lat !== "number" ||
                    typeof p.lng !== "number"
                  ) {
                    return;
                  }
                  setDriverLocation({
                    lat: p.lat,
                    lng: p.lng,
                    heading: typeof p.heading === "number" ? p.heading : null,
                    updated_at:
                      typeof p.updated_at === "string"
                        ? p.updated_at
                        : new Date().toISOString(),
                    is_stale: false,
                  });
                }
              )
              .on(
                "broadcast",
                { event: "driver_arrived" },
                (msg: { payload?: Record<string, unknown> }) => {
                  const p = msg.payload;
                  const arrivedAt =
                    typeof p?.driver_arrived_at === "string"
                      ? p.driver_arrived_at
                      : new Date().toISOString();
                  setActiveOrder((prev) =>
                    prev && prev.id === activeOrderId
                      ? {
                          ...prev,
                          driver_arrived_at:
                            prev.driver_arrived_at ?? arrivedAt,
                        }
                      : prev
                  );
                }
              )
              .on(
                "broadcast",
                { event: "pickup_photo_uploaded" },
                () => {
                  void refreshActiveOrder();
                }
              )
              .on(
                "broadcast",
                { event: "handover_photo_uploaded" },
                () => {
                  void refreshActiveOrder();
                }
              )
              .on(
                "broadcast",
                { event: "dispute_photo_uploaded" },
                () => {
                  void refreshActiveOrder();
                }
              )
              .on(
                "broadcast",
                { event: "admin_force_closed" },
                () => {
                  void refreshActiveOrder();
                }
              )
              .subscribe();
          } catch {
            // Fallback poll handles updates cleanly
          }
        })();

        cleanupRealtime = () => {
          void supabase.removeChannel(orderChannel);
          if (gpsChannel) {
            void supabase.removeChannel(gpsChannel);
          }
        };
      } catch {
        // Fallback poll remains active
      }
    }

    return () => {
      cancelled = true;
      clearInterval(pollInterval);
      if (cleanupRealtime) cleanupRealtime();
    };
  }, [canLoadOrders, activeOrderId, refreshActiveOrder]);

  const value = useMemo(
    () => ({
      activeOrder,
      driverLocation,
      refreshActiveOrder,
    }),
    [activeOrder, driverLocation, refreshActiveOrder]
  );

  return (
    <ActiveOrderContext.Provider value={value}>
      {children}
    </ActiveOrderContext.Provider>
  );
}

export function useActiveOrder(): ActiveOrderContextValue {
  const ctx = useContext(ActiveOrderContext);
  if (!ctx) {
    throw new Error("useActiveOrder must be used inside ActiveOrderProvider.");
  }
  return ctx;
}
