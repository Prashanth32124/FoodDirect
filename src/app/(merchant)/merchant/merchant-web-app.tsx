"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  Bell,
  BellRing,
  CheckCircle2,
  Clock,
  Copy,
  IndianRupee,
  LogOut,
  Printer,
  QrCode,
  RefreshCw,
  ShieldAlert,
  Store,
  UtensilsCrossed,
} from "lucide-react";
import { FoodImage } from "@/components/customer/FoodImage";
import { VegNonVegIcon } from "@/components/customer/VegNonVegIcon";
import { getDishVisualMeta } from "@/lib/food-catalog";
import { formatINR } from "@/lib/money";
import { getPortalLabelForRole, getPortalPathForRole } from "@/lib/phone";
import { createClient as createSupabaseBrowserClient } from "@/lib/supabase/client";
import {
  playChimeBeep,
  requestBrowserNotificationPermission,
  sendBrowserNotification,
} from "@/lib/web-alert";

interface MeState {
  user: { id: string; phone: string; full_name: string | null; role: string };
}

interface MerchantOutlet {
  id: string;
  name: string;
  area: string;
  is_open: boolean;
}

interface MerchantOrder {
  id: string;
  order_code: string;
  restaurant_id: string;
  status: string;
  delivery_address: string;
  distance_meters: number;
  food_base_paise?: number;
  food_subtotal_paise: number;
  total_paise: number;
  merchant_deadline_at: string | null;
  merchant_ready_at?: string | null;
  cancel_stage: string | null;
  created_at: string;
  restaurant: { id: string; name: string; area: string } | null;
  items: Array<{
    id: string;
    item_name_snapshot: string;
    qty: number;
    unit_base_price_paise?: number;
    unit_price_paise: number;
  }>;
}

interface PayoutRow {
  id: string;
  order_id: string;
  amount_paise: number;
  pg_transfer_ref: string | null;
  status: string;
  created_at: string;
}

interface MerchantQrData {
  restaurant_id: string;
  restaurant_name: string;
  area: string;
  qr_payload: string;
  qr_data_url: string;
}

interface MerchantMenuItem {
  id: string;
  restaurant_id: string;
  name: string;
  category: string;
  is_veg: boolean;
  dine_in_price_paise: number;
  base_price_paise?: number;
  is_available: boolean;
  menu_proof_photo_url?: string | null;
}

type MerchantTab = "orders" | "qr" | "menu" | "payouts";
type OrderFilter = "new" | "preparing" | "ready" | "completed";

const DEADLINE_WINDOW_MS = 3 * 60_000;

function getTodayIstDateString(): string {
  return new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 10);
}

function getIstDateString(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  return new Date(ts + 330 * 60 * 1000).toISOString().slice(0, 10);
}

function formatCountdown(deadlineIso: string | null, nowMs: number) {
  if (!deadlineIso) return { label: "—", expired: false };
  const remainingMs = Math.max(0, Date.parse(deadlineIso) - nowMs);
  const secs = Math.floor(remainingMs / 1000);
  const mm = String(Math.floor(secs / 60)).padStart(2, "0");
  const ss = String(secs % 60).padStart(2, "0");
  return {
    label: `${mm}:${ss}`,
    pct: Math.min(100, Math.round((remainingMs / DEADLINE_WINDOW_MS) * 100)),
    expired: remainingMs <= 0,
  };
}

function formatElapsed(createdIso: string, nowMs: number): string {
  const ts = Date.parse(createdIso);
  if (Number.isNaN(ts)) return "—";
  const mins = Math.max(0, Math.floor((nowMs - ts) / 60_000));
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  return `${Math.floor(mins / 60)}h ${mins % 60}m`;
}

function payoutStatusClass(status: string): string {
  if (status === "SUCCESS" || status === "MANUAL_PAID") {
    return "bg-[#1BA672]/10 text-[#1BA672]";
  }
  if (status === "FAILED") {
    return "bg-[#D32F2F]/10 text-[#D32F2F]";
  }
  if (status === "RETRY") {
    return "bg-[#FF2E7E]/10 text-[#FF2E7E]";
  }
  return "bg-[#F4F5F7] text-[#686B78]";
}

export function MerchantWebApp({
  devBypassEnabled = false,
  initialUser,
}: {
  devBypassEnabled?: boolean;
  initialUser?: MeState["user"] | null;
}) {
  const [me, setMe] = useState<MeState | null>(
    initialUser ? { user: initialUser } : null
  );
  const [authLoaded, setAuthLoaded] = useState(initialUser !== undefined);
  const [tab, setTab] = useState<MerchantTab>("orders");
  const [orderFilter, setOrderFilter] = useState<OrderFilter>("new");

  const [restaurants, setRestaurants] = useState<MerchantOutlet[]>([]);
  const [incoming, setIncoming] = useState<MerchantOrder[]>([]);
  const [activeOrders, setActiveOrders] = useState<MerchantOrder[]>([]);
  const [history, setHistory] = useState<MerchantOrder[]>([]);
  const [payouts, setPayouts] = useState<PayoutRow[]>([]);
  const [markingReadyId, setMarkingReadyId] = useState<string | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [respondingId, setRespondingId] = useState<string | null>(null);
  const [togglingOutletId, setTogglingOutletId] = useState<string | null>(null);

  const [alertsEnabled, setAlertsEnabled] = useState(false);
  const alertsEnabledRef = useRef(false);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const seenIncomingRef = useRef<Set<string>>(new Set());
  const ordersInFlightRef = useRef(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    alertsEnabledRef.current = alertsEnabled;
  }, [alertsEnabled]);

  const [selectedOutletId, setSelectedOutletId] = useState<string>("");
  const [qrData, setQrData] = useState<MerchantQrData | null>(null);
  const [qrLoading, setQrLoading] = useState(false);
  const [copiedQr, setCopiedQr] = useState(false);

  const [menuItems, setMenuItems] = useState<MerchantMenuItem[]>([]);
  const [menuLoading, setMenuLoading] = useState(false);
  const [togglingMenuId, setTogglingMenuId] = useState<string | null>(null);

  const loadMe = useCallback(async () => {
    try {
      const res = await fetch("/api/me", {
        cache: "no-store",
        credentials: "same-origin",
      });
      if (res.ok) setMe((await res.json()) as MeState);
      else if (res.status === 401 || res.status === 403) setMe(null);
    } catch {
      // Preserve current session state on transient network errors
    } finally {
      setAuthLoaded(true);
    }
  }, []);

  const loadOrders = useCallback(async () => {
    if (ordersInFlightRef.current) return;
    ordersInFlightRef.current = true;
    try {
      const res = await fetch("/api/merchant/orders", { cache: "no-store" });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.error ?? "Failed to load orders.");
      }
      const json = await res.json();
      const nextIncoming = (json.incoming ?? []) as MerchantOrder[];
      const nextOutlets = (json.restaurants ?? []) as MerchantOutlet[];
      setRestaurants(nextOutlets);
      setSelectedOutletId((prev) => prev || nextOutlets[0]?.id || "");
      setIncoming(nextIncoming);
      setActiveOrders((json.active ?? []) as MerchantOrder[]);
      setHistory((json.history ?? []) as MerchantOrder[]);
      setPayouts((json.payouts ?? []) as PayoutRow[]);
      setError(null);

      for (const order of nextIncoming) {
        if (!seenIncomingRef.current.has(order.id)) {
          seenIncomingRef.current.add(order.id);
          if (alertsEnabledRef.current) {
            const summary = order.items
              .map((i) => `${i.qty}x ${i.item_name_snapshot}`)
              .join(", ");
            sendBrowserNotification(
              `New Paid Order ${order.order_code}`,
              `Payout ${formatINR(
                order.food_base_paise ?? order.food_subtotal_paise
              )}. Confirm stock: ${summary}`
            );
            playChimeBeep(audioCtxRef.current);
          }
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load orders.");
    } finally {
      ordersInFlightRef.current = false;
    }
  }, []);

  const loadQr = useCallback(async (restaurantId: string) => {
    if (!restaurantId) return;
    setQrLoading(true);
    setCopiedQr(false);
    try {
      const res = await fetch(
        `/api/merchant/qr?restaurant_id=${encodeURIComponent(restaurantId)}`,
        { cache: "no-store" }
      );
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Failed to load QR.");
      setQrData(json as MerchantQrData);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load Counter QR."
      );
    } finally {
      setQrLoading(false);
    }
  }, []);

  const loadMenu = useCallback(async (restaurantId: string) => {
    if (!restaurantId) return;
    setMenuLoading(true);
    try {
      const res = await fetch(
        `/api/restaurants/${encodeURIComponent(restaurantId)}`,
        { cache: "no-store" }
      );
      if (res.ok) {
        const json = await res.json();
        setMenuItems((json.menu_items ?? []) as MerchantMenuItem[]);
      }
    } finally {
      setMenuLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMe();
  }, [loadMe]);

  useEffect(() => {
    if (!me || me.user.role !== "merchant") return;
    void loadOrders();

    const pollId = setInterval(() => {
      void loadOrders();
    }, 5_000);

    let cleanupRealtime: (() => void) | undefined;
    if (
      process.env.NEXT_PUBLIC_SUPABASE_URL &&
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
    ) {
      try {
        const supabase = createSupabaseBrowserClient();
        const channel = supabase
          .channel("merchant-web-orders")
          .on(
            "postgres_changes",
            { event: "*", schema: "public", table: "orders" },
            () => {
              void loadOrders();
            }
          )
          .subscribe();
        cleanupRealtime = () => {
          void supabase.removeChannel(channel);
        };
      } catch {
        // Polling fallback
      }
    }

    return () => {
      clearInterval(pollId);
      if (cleanupRealtime) cleanupRealtime();
    };
  }, [me, loadOrders]);

  useEffect(() => {
    if (!selectedOutletId || me?.user.role !== "merchant") return;
    // Load menu early so VegNonVegIcon accurately resolves on Live Orders too
    void loadMenu(selectedOutletId);
  }, [selectedOutletId, me?.user.role, loadMenu]);

  useEffect(() => {
    if (tab === "qr" && selectedOutletId && me?.user.role === "merchant") {
      void loadQr(selectedOutletId);
    }
  }, [tab, selectedOutletId, me?.user.role, loadQr]);

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 1_000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (!alertsEnabled || incoming.length === 0) return;
    const alarmId = setInterval(() => {
      playChimeBeep(audioCtxRef.current);
    }, 4_000);
    return () => clearInterval(alarmId);
  }, [alertsEnabled, incoming.length]);

  async function handleEnableAlerts() {
    const perm = await requestBrowserNotificationPermission();
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      if (AudioCtx && !audioCtxRef.current) {
        audioCtxRef.current = new AudioCtx();
      }
      playChimeBeep(audioCtxRef.current);
    } catch {
      // Ignore
    }
    setAlertsEnabled(true);
    setActionMsg(
      perm === "granted"
        ? "Order alerts and sound chime enabled."
        : "Sound chime enabled."
    );
  }

  async function handleRespond(
    order: MerchantOrder,
    action: "ACCEPT" | "REJECT"
  ) {
    setRespondingId(order.id);
    setActionMsg(null);
    setError(null);
    try {
      const res = await fetch(`/api/merchant/orders/${order.id}/respond`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          ...(action === "REJECT"
            ? { reject_reason: "Out of stock confirmed by kitchen" }
            : {}),
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Response failed.");

      setActionMsg(
        action === "ACCEPT"
          ? `Accepted ${order.order_code}. Delivery partners notified.`
          : `Rejected ${order.order_code}. ${formatINR(
              order.total_paise
            )} refunded to customer wallet.`
      );
      if (action === "ACCEPT") setOrderFilter("preparing");
      await loadOrders();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to respond.");
      await loadOrders();
    } finally {
      setRespondingId(null);
    }
  }

  async function handleMarkReady(order: MerchantOrder) {
    setMarkingReadyId(order.id);
    setActionMsg(null);
    setError(null);
    try {
      const res = await fetch(`/api/merchant/orders/${order.id}/ready`, {
        method: "POST",
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error ?? "Failed to mark order ready.");
      }
      setActionMsg(`${order.order_code} marked Ready for Pickup.`);
      setOrderFilter("ready");
      await loadOrders();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not mark order ready."
      );
      await loadOrders();
    } finally {
      setMarkingReadyId(null);
    }
  }

  async function handleToggleOutlet(outlet: MerchantOutlet) {
    setTogglingOutletId(outlet.id);
    try {
      const res = await fetch(
        `/api/merchant/restaurants/${outlet.id}/status`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ is_open: !outlet.is_open }),
        }
      );
      if (res.ok) await loadOrders();
    } finally {
      setTogglingOutletId(null);
    }
  }

  async function handleToggleMenuItem(item: MerchantMenuItem) {
    setTogglingMenuId(item.id);
    setError(null);
    try {
      const nextVal = !item.is_available;
      const res = await fetch(`/api/merchant/menu/${item.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ is_available: nextVal }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error ?? "Failed to update item availability.");
      }
      setMenuItems((prev) =>
        prev.map((m) =>
          m.id === item.id ? { ...m, is_available: nextVal } : m
        )
      );
      setActionMsg(
        `${item.name} marked ${nextVal ? "In Stock" : "Out of Stock"}.`
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Could not update menu item."
      );
    } finally {
      setTogglingMenuId(null);
    }
  }

  async function handleSignOut() {
    await fetch("/api/auth/logout", {
      method: "POST",
      credentials: "same-origin",
    }).catch(() => undefined);
    try {
      await createSupabaseBrowserClient().auth.signOut();
    } catch {
      // Ignore
    }
    setMe(null);
    window.location.assign("/login?next=/merchant");
  }

  const vegByName = useMemo(() => {
    const map = new Map<string, boolean>();
    for (const item of menuItems) {
      map.set(item.name.trim().toLowerCase(), item.is_veg);
    }
    return map;
  }, [menuItems]);

  const preparingOrders = useMemo(
    () =>
      activeOrders.filter(
        (o) =>
          !o.merchant_ready_at &&
          (o.status === "CONFIRMED" || o.status === "DRIVER_ASSIGNED")
      ),
    [activeOrders]
  );

  const readyOrders = useMemo(
    () =>
      activeOrders.filter(
        (o) =>
          Boolean(o.merchant_ready_at) ||
          o.status === "DRIVER_AT_RESTAURANT" ||
          o.status === "QR_SCANNED_PAID" ||
          o.status === "OUT_FOR_DELIVERY"
      ),
    [activeOrders]
  );

  const todaySettledPaise = useMemo(() => {
    const todayIst = getTodayIstDateString();
    let total = 0;
    for (const p of payouts) {
      if (
        (p.status === "SUCCESS" || p.status === "MANUAL_PAID") &&
        getIstDateString(p.created_at) === todayIst
      ) {
        total += p.amount_paise;
      }
    }
    return total;
  }, [payouts]);

  const ordersFulfilled = useMemo(
    () => history.filter((h) => h.status === "DELIVERED").length,
    [history]
  );

  if (!authLoaded) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-white text-sm font-medium text-[#686B78]">
        Loading Food Direct Partner...
      </div>
    );
  }

  if (!me || me.user.role !== "merchant") {
    const portalPath = me
      ? getPortalPathForRole(me.user.role)
      : "/login?next=/merchant";
    const portalLabel = me
      ? getPortalLabelForRole(me.user.role)
      : "Sign In as Merchant";
    return (
      <div className="flex min-h-dvh items-center justify-center bg-white px-4 text-[#111827]">
        <div className="w-full max-w-md space-y-4 rounded-2xl border border-[#EAECEF] bg-white p-6 text-center">
          <div className="mx-auto flex size-12 items-center justify-center rounded-full bg-[#F4F5F7] text-[#111827]">
            {me ? (
              <ShieldAlert className="size-6" />
            ) : (
              <Store className="size-6 text-[#00A859]" />
            )}
          </div>
          <h1 className="text-xl font-extrabold tracking-tight text-[#111827]">
            Food Direct Partner — Restaurant
          </h1>
          <p className="text-[13px] leading-relaxed text-[#686B78]">
            {me ? (
              <>
                You are signed in as{" "}
                <strong className="uppercase text-[#111827]">
                  {me.user.role}
                </strong>{" "}
                ({me.user.phone}). This portal is restricted to partner
                restaurants.
              </>
            ) : devBypassEnabled ? (
              "Sign in with your partner kitchen phone number (+919000000004) to confirm live orders, toggle menu availability, and display your Counter QR."
            ) : (
              "Sign in with your registered partner kitchen mobile number to confirm live orders, toggle menu availability, and display your Counter QR."
            )}
          </p>
          <Link
            href={portalPath}
            className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#00A859] px-4 text-sm font-bold text-white hover:bg-[#008F4C]"
          >
            <span>{me ? `Open ${portalLabel}` : "Sign In as Merchant"}</span>
            <ArrowRight className="size-4" />
          </Link>
          {me && (
            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-[#EAECEF] bg-white text-sm font-semibold text-[#111827] hover:bg-[#F4F5F7]"
            >
              <LogOut className="size-4" />
              <span>Sign Out / Switch Account</span>
            </button>
          )}
        </div>
      </div>
    );
  }

  const activeOutlet =
    restaurants.find((r) => r.id === selectedOutletId) ?? restaurants[0] ?? null;
  const isMultiBranch = restaurants.length > 1;

  const displayedOrders =
    orderFilter === "new"
      ? incoming
      : orderFilter === "preparing"
        ? preparingOrders
        : orderFilter === "ready"
          ? readyOrders
          : history;

  return (
    <div className="min-h-dvh bg-white text-[#111827]">
      {/* Clean Sticky Header */}
      <header className="sticky top-0 z-20 border-b border-[#EAECEF] bg-white">
        <div className="mx-auto max-w-6xl px-4">
          {/* Row 1: Restaurant Name + Open/Closed Toggle + Actions */}
          <div className="flex h-16 items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-[#00A859] text-white">
                <Store className="size-4" />
              </span>
              <div className="min-w-0">
                {isMultiBranch ? (
                  <select
                    value={activeOutlet?.id ?? ""}
                    onChange={(e) => setSelectedOutletId(e.target.value)}
                    className="max-w-[210px] truncate rounded-lg border border-[#EAECEF] bg-[#F4F5F7] px-2 py-1 text-[14px] font-extrabold text-[#111827] outline-none"
                  >
                    {restaurants.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <p className="truncate text-[15px] font-extrabold tracking-tight text-[#111827] sm:text-[16px]">
                    {activeOutlet?.name ?? "Food Direct Partner"}
                  </p>
                )}
                <p className="truncate text-[11px] font-medium text-[#686B78]">
                  {activeOutlet?.area ?? "Restaurant Partner"} • 0% Commission
                </p>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              {activeOutlet && (
                <button
                  type="button"
                  disabled={togglingOutletId === activeOutlet.id}
                  onClick={() => void handleToggleOutlet(activeOutlet)}
                  className={`inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px] font-bold transition-colors ${
                    activeOutlet.is_open
                      ? "bg-[#00A859] text-white hover:bg-[#008F4C]"
                      : "bg-[#D32F2F] text-white hover:opacity-90"
                  }`}
                >
                  <span className="size-2 rounded-full bg-white" />
                  <span>{activeOutlet.is_open ? "Open" : "Closed"}</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => void handleEnableAlerts()}
                aria-label="Enable kitchen alerts"
                className={`flex size-8 items-center justify-center rounded-full border transition-colors ${
                  alertsEnabled
                    ? "border-[#00A859]/30 bg-[#00A859]/10 text-[#00A859]"
                    : "border-[#EAECEF] bg-[#F4F5F7] text-[#111827] hover:bg-[#EAECEF]"
                }`}
              >
                {alertsEnabled ? (
                  <BellRing className="size-4" />
                ) : (
                  <Bell className="size-4" />
                )}
              </button>

              <button
                type="button"
                onClick={() => void handleSignOut()}
                className="inline-flex h-8 items-center gap-1 rounded-full border border-[#EAECEF] bg-white px-2.5 text-[12px] font-semibold text-[#111827] hover:bg-[#F4F5F7]"
              >
                <LogOut className="size-3.5" />
                <span className="hidden sm:inline">Sign Out</span>
              </button>
            </div>
          </div>

          {/* Row 2: Clean 4-Tab Bar */}
          <nav className="no-scrollbar flex items-center gap-1 overflow-x-auto pb-0">
            {[
              {
                key: "orders" as const,
                label: "Live Orders",
                icon: BellRing,
                badge: incoming.length > 0 ? incoming.length : null,
              },
              {
                key: "qr" as const,
                label: "Counter QR",
                icon: QrCode,
                badge: null,
              },
              {
                key: "menu" as const,
                label: "Menu",
                icon: UtensilsCrossed,
                badge: null,
              },
              {
                key: "payouts" as const,
                label: "Payouts",
                icon: IndianRupee,
                badge: null,
              },
            ].map(({ key, label, icon: Icon, badge }) => {
              const active = tab === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setTab(key)}
                  className={`relative inline-flex shrink-0 items-center gap-1.5 px-3.5 py-2.5 text-[13px] font-bold transition-colors ${
                    active
                      ? "text-[#111827]"
                      : "text-[#686B78] hover:text-[#111827]"
                  }`}
                >
                  <Icon
                    className={`size-4 ${active ? "text-[#00A859]" : ""}`}
                  />
                  <span>{label}</span>
                  {badge !== null && (
                    <span className="rounded-full bg-[#FF2E7E] px-1.5 py-0.5 text-[10px] font-extrabold text-white tabular-nums">
                      {badge}
                    </span>
                  )}
                  {active && (
                    <span className="absolute bottom-0 left-2 right-2 h-[2.5px] rounded-t-full bg-[#00A859]" />
                  )}
                </button>
              );
            })}
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-5 px-4 py-5">
        {actionMsg && (
          <div className="flex items-center gap-2 rounded-xl border border-[#1BA672]/25 bg-[#1BA672]/10 px-4 py-3 text-[13px] font-semibold text-[#111827]">
            <CheckCircle2 className="size-4 shrink-0 text-[#1BA672]" />
            <span>{actionMsg}</span>
          </div>
        )}

        {error && (
          <div className="flex items-center gap-2 rounded-xl border border-[#D32F2F]/25 bg-[#D32F2F]/5 px-4 py-3 text-[13px] font-semibold text-[#D32F2F]">
            <AlertTriangle className="size-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* LIVE ORDERS TAB */}
        {tab === "orders" && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              {/* Horizontal Status Filter Pills with Live Counts */}
              <div className="no-scrollbar flex items-center gap-2 overflow-x-auto py-0.5">
                {[
                  {
                    key: "new" as const,
                    label: "New",
                    count: incoming.length,
                    urgent: incoming.length > 0,
                  },
                  {
                    key: "preparing" as const,
                    label: "Preparing",
                    count: preparingOrders.length,
                    urgent: false,
                  },
                  {
                    key: "ready" as const,
                    label: "Ready for Pickup",
                    count: readyOrders.length,
                    urgent: false,
                  },
                  {
                    key: "completed" as const,
                    label: "Completed",
                    count: history.length,
                    urgent: false,
                  },
                ].map((pill) => {
                  const active = orderFilter === pill.key;
                  return (
                    <button
                      key={pill.key}
                      type="button"
                      onClick={() => setOrderFilter(pill.key)}
                      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3.5 py-2 text-[12px] font-bold transition-colors ${
                        active
                          ? "border-[#111827] bg-[#111827] text-white"
                          : "border-[#EAECEF] bg-white text-[#111827] hover:bg-[#F4F5F7]"
                      }`}
                    >
                      <span>{pill.label}</span>
                      <span
                        className={`rounded-full px-1.5 py-0.5 text-[10px] font-extrabold tabular-nums ${
                          active
                            ? "bg-white/20 text-white"
                            : pill.urgent
                              ? "bg-[#FF2E7E] text-white"
                              : "bg-[#F4F5F7] text-[#686B78]"
                        }`}
                      >
                        {pill.count}
                      </span>
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => void loadOrders()}
                className="inline-flex items-center gap-1.5 rounded-full border border-[#EAECEF] bg-white px-3 py-1.5 text-[12px] font-bold text-[#111827] hover:bg-[#F4F5F7]"
              >
                <RefreshCw className="size-3.5" />
                <span>Refresh</span>
              </button>
            </div>

            {displayedOrders.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-[#EAECEF] bg-[#F4F5F7]/60 px-4 py-14 text-center">
                <p className="text-[14px] font-bold text-[#111827]">
                  No {orderFilter} orders right now
                </p>
                <p className="mt-1 text-[12px] text-[#686B78]">
                  Paid orders appear automatically with sound alerts every 5
                  seconds.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {displayedOrders.map((order) => {
                  const isIncoming = order.status === "PAID_ESCROW";
                  const cd = isIncoming
                    ? formatCountdown(order.merchant_deadline_at, nowMs)
                    : null;
                  const payoutPaise =
                    order.food_base_paise ?? order.food_subtotal_paise;
                  const isPreparing =
                    orderFilter === "preparing" &&
                    !order.merchant_ready_at &&
                    (order.status === "CONFIRMED" ||
                      order.status === "DRIVER_ASSIGNED");

                  return (
                    <div
                      key={order.id}
                      className={`flex flex-col justify-between rounded-2xl border bg-white p-4 ${
                        isIncoming ? "border-[#FF2E7E]/50" : "border-[#EAECEF]"
                      }`}
                    >
                      <div className="space-y-3">
                        {/* Order Header */}
                        <div className="flex items-center justify-between gap-2 border-b border-[#EAECEF] pb-3">
                          <div>
                            <p className="font-mono text-[15px] font-extrabold text-[#111827] tabular-nums">
                              {order.order_code}
                            </p>
                            {isMultiBranch && order.restaurant?.name && (
                              <p className="text-[11px] font-semibold text-[#686B78]">
                                {order.restaurant.name}
                              </p>
                            )}
                          </div>

                          {isIncoming && cd ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-[#FF2E7E]/10 px-2.5 py-1 font-mono text-[12px] font-extrabold text-[#FF2E7E] tabular-nums">
                              <Clock className="size-3.5" />
                              {cd.expired ? "EXPIRED" : cd.label}
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-full bg-[#F4F5F7] px-2.5 py-1 text-[11px] font-bold text-[#686B78] tabular-nums">
                              <Clock className="size-3" />
                              {formatElapsed(order.created_at, nowMs)}
                            </span>
                          )}
                        </div>

                        {/* Itemized List */}
                        <ul className="space-y-2">
                          {order.items.map((item) => {
                            const isVeg =
                              vegByName.get(
                                item.item_name_snapshot.trim().toLowerCase()
                              ) ?? true;
                            const linePaise =
                              (item.unit_base_price_paise ??
                                item.unit_price_paise) * item.qty;
                            return (
                              <li
                                key={item.id}
                                className="flex items-center justify-between gap-2 text-[13px]"
                              >
                                <span className="flex min-w-0 items-center gap-2 font-semibold text-[#111827]">
                                  <VegNonVegIcon isVeg={isVeg} size={14} />
                                  <span className="truncate">
                                    {item.qty} × {item.item_name_snapshot}
                                  </span>
                                </span>
                                <span className="shrink-0 font-bold text-[#111827] tabular-nums">
                                  {formatINR(linePaise)}
                                </span>
                              </li>
                            );
                          })}
                        </ul>

                        {/* Restaurant Payout Strip */}
                        <div className="flex items-center justify-between rounded-xl bg-[#F4F5F7] px-3 py-2 text-[12px]">
                          <span className="font-semibold text-[#686B78]">
                            Your Payout (0% fee)
                          </span>
                          <span className="text-[14px] font-extrabold text-[#1BA672] tabular-nums">
                            {formatINR(payoutPaise)}
                          </span>
                        </div>
                      </div>

                      {/* Clean Action Buttons */}
                      <div className="mt-4">
                        {isIncoming ? (
                          <div className="flex gap-2">
                            <button
                              type="button"
                              disabled={
                                respondingId === order.id || Boolean(cd?.expired)
                              }
                              onClick={() => void handleRespond(order, "ACCEPT")}
                              className="h-11 flex-1 rounded-xl bg-[#00A859] text-[13px] font-bold text-white transition-colors hover:bg-[#008F4C] disabled:opacity-50"
                            >
                              Accept &amp; Start Preparing
                            </button>
                            <button
                              type="button"
                              disabled={respondingId === order.id}
                              onClick={() => void handleRespond(order, "REJECT")}
                              className="h-11 rounded-xl border border-[#D32F2F]/35 bg-white px-4 text-[13px] font-bold text-[#D32F2F] hover:bg-[#D32F2F]/5 disabled:opacity-50"
                            >
                              Reject
                            </button>
                          </div>
                        ) : isPreparing ? (
                          <button
                            type="button"
                            disabled={markingReadyId === order.id}
                            onClick={() => void handleMarkReady(order)}
                            className="h-11 w-full rounded-xl bg-[#00A859] text-[13px] font-bold text-white transition-colors hover:bg-[#008F4C] disabled:opacity-50"
                          >
                            {markingReadyId === order.id
                              ? "Saving..."
                              : "Mark Ready for Pickup"}
                          </button>
                        ) : orderFilter === "ready" ? (
                          <div className="flex items-center justify-between gap-2">
                            <span className="rounded-full bg-[#1BA672]/10 px-2.5 py-1 text-[11px] font-bold text-[#1BA672]">
                              {order.status === "DRIVER_AT_RESTAURANT"
                                ? "Rider at Counter"
                                : order.status === "OUT_FOR_DELIVERY"
                                  ? "Picked Up"
                                  : "Ready for Pickup"}
                            </span>
                            <button
                              type="button"
                              onClick={() => setTab("qr")}
                              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#EAECEF] bg-white px-3 text-[12px] font-bold text-[#111827] hover:bg-[#F4F5F7]"
                            >
                              <QrCode className="size-3.5 text-[#00A859]" />
                              <span>Show Counter QR</span>
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center justify-between text-[12px]">
                            <span
                              className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                                order.status === "DELIVERED"
                                  ? "bg-[#1BA672]/10 text-[#1BA672]"
                                  : "bg-[#D32F2F]/10 text-[#D32F2F]"
                              }`}
                            >
                              {order.status.replaceAll("_", " ")}
                            </span>
                            <span className="text-[#686B78] tabular-nums">
                              {new Date(order.created_at).toLocaleDateString()}
                            </span>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* COUNTER QR TAB */}
        {tab === "qr" && (
          <div className="space-y-6">
            <div className="mx-auto max-w-md rounded-2xl border border-[#EAECEF] bg-white p-6 text-center">
              {qrLoading || !qrData ? (
                <div className="py-16 text-[13px] font-medium text-[#686B78]">
                  Loading signed Counter QR...
                </div>
              ) : (
                <div className="space-y-4">
                  <span className="inline-block rounded-full bg-[#00A859]/10 px-3 py-1 text-[11px] font-bold text-[#00A859]">
                    0% Commission • Verified Counter QR
                  </span>
                  <div>
                    <h2 className="text-[20px] font-extrabold tracking-tight text-[#111827]">
                      {qrData.restaurant_name}
                    </h2>
                    <p className="text-[12px] text-[#686B78]">{qrData.area}</p>
                  </div>

                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={qrData.qr_data_url}
                    alt="Signed Restaurant Counter QR"
                    className="mx-auto size-64 rounded-2xl border border-[#EAECEF] bg-white p-3"
                  />

                  <p className="text-[13px] font-semibold text-[#111827]">
                    Driver scans at pickup for instant payout
                  </p>

                  <div className="flex gap-2 print:hidden">
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(qrData.qr_payload);
                        setCopiedQr(true);
                      }}
                      className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl border border-[#EAECEF] bg-white text-[12px] font-bold text-[#111827] hover:bg-[#F4F5F7]"
                    >
                      <Copy className="size-3.5" />
                      <span>{copiedQr ? "Copied QR" : "Copy Payload"}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => window.print()}
                      className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#00A859] text-[12px] font-bold text-white hover:bg-[#008F4C]"
                    >
                      <Printer className="size-3.5" />
                      <span>Print QR</span>
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Recent QR-Verified Pickup Payouts */}
            <div className="mx-auto max-w-2xl overflow-hidden rounded-2xl border border-[#EAECEF] bg-white">
              <div className="border-b border-[#EAECEF] bg-[#F4F5F7] px-4 py-3">
                <h3 className="text-[13px] font-extrabold text-[#111827]">
                  Recent QR-Verified Pickup Payouts
                </h3>
              </div>
              {payouts.length === 0 ? (
                <p className="px-4 py-8 text-center text-[13px] text-[#686B78]">
                  No QR-verified payouts settled yet.
                </p>
              ) : (
                <div className="divide-y divide-[#EAECEF]">
                  {payouts.slice(0, 8).map((p) => (
                    <div
                      key={p.id}
                      className="flex items-center justify-between gap-3 px-4 py-3 text-[13px]"
                    >
                      <div>
                        <p className="font-mono text-[12px] font-bold text-[#111827] tabular-nums">
                          {p.pg_transfer_ref ?? p.status}
                        </p>
                        <p className="text-[11px] text-[#686B78] tabular-nums">
                          {new Date(p.created_at).toLocaleString()}
                        </p>
                      </div>
                      <div className="flex items-center gap-3">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${payoutStatusClass(
                            p.status
                          )}`}
                        >
                          {p.status}
                        </span>
                        <span className="font-extrabold text-[#1BA672] tabular-nums">
                          {formatINR(p.amount_paise)}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* MENU TAB */}
        {tab === "menu" && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-[17px] font-extrabold tracking-tight text-[#111827]">
                Menu Availability{" "}
                <span className="text-[13px] font-semibold text-[#686B78] tabular-nums">
                  ({menuItems.length} dishes)
                </span>
              </h2>
              <button
                type="button"
                onClick={() => activeOutlet && void loadMenu(activeOutlet.id)}
                className="inline-flex items-center gap-1.5 rounded-full border border-[#EAECEF] bg-white px-3 py-1.5 text-[12px] font-bold text-[#111827] hover:bg-[#F4F5F7]"
              >
                <RefreshCw className="size-3.5" />
                <span>Refresh</span>
              </button>
            </div>

            <div className="overflow-hidden rounded-2xl border border-[#EAECEF] bg-white">
              {menuLoading ? (
                <p className="px-4 py-12 text-center text-[13px] text-[#686B78]">
                  Loading menu items...
                </p>
              ) : menuItems.length === 0 ? (
                <p className="px-4 py-12 text-center text-[13px] text-[#686B78]">
                  No menu items found for this outlet.
                </p>
              ) : (
                <div className="divide-y divide-[#EAECEF]">
                  {menuItems.map((item) => {
                    const dishMeta = getDishVisualMeta(item);
                    const basePaise =
                      item.base_price_paise ?? item.dine_in_price_paise;
                    const busy = togglingMenuId === item.id;

                    return (
                      <div
                        key={item.id}
                        className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-[#F9FAFB]"
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          <div className="relative size-14 shrink-0 overflow-hidden rounded-xl border border-[#EAECEF] bg-[#F4F5F7]">
                            <FoodImage
                              src={dishMeta.image}
                              alt={item.name}
                              sizes="56px"
                              className={`object-cover ${
                                item.is_available ? "" : "opacity-50 grayscale"
                              }`}
                            />
                          </div>
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <VegNonVegIcon isVeg={item.is_veg} size={13} />
                              <p className="truncate text-[14px] font-bold text-[#111827]">
                                {item.name}
                              </p>
                            </div>
                            <p className="text-[12px] text-[#686B78]">
                              {item.category}
                            </p>
                            <p className="text-[13px] font-extrabold text-[#111827] tabular-nums">
                              {formatINR(basePaise)}
                            </p>
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-2.5">
                          <span
                            className={`hidden text-[11px] font-bold sm:inline ${
                              item.is_available
                                ? "text-[#1BA672]"
                                : "text-[#686B78]"
                            }`}
                          >
                            {item.is_available ? "In Stock" : "Out of Stock"}
                          </span>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={item.is_available}
                            aria-label={`Toggle availability for ${item.name}`}
                            disabled={busy}
                            onClick={() => void handleToggleMenuItem(item)}
                            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors disabled:opacity-50 ${
                              item.is_available
                                ? "bg-[#00A859]"
                                : "bg-[#EAECEF]"
                            }`}
                          >
                            <span
                              className={`inline-block size-5 transform rounded-full bg-white transition-transform ${
                                item.is_available
                                  ? "translate-x-5"
                                  : "translate-x-0.5"
                              }`}
                            />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {/* PAYOUTS TAB */}
        {tab === "payouts" && (
          <div className="space-y-5">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="rounded-2xl border border-[#EAECEF] bg-white p-4">
                <p className="text-[12px] font-semibold text-[#686B78]">
                  Today&apos;s Settled Payouts
                </p>
                <p className="mt-1 text-2xl font-extrabold tracking-tight text-[#1BA672] tabular-nums">
                  {formatINR(todaySettledPaise)}
                </p>
              </div>
              <div className="rounded-2xl border border-[#EAECEF] bg-white p-4">
                <p className="text-[12px] font-semibold text-[#686B78]">
                  Orders Fulfilled
                </p>
                <p className="mt-1 text-2xl font-extrabold tracking-tight text-[#111827] tabular-nums">
                  {ordersFulfilled}
                </p>
              </div>
              <div className="flex flex-col justify-between rounded-2xl border border-[#EAECEF] bg-white p-4">
                <p className="text-[12px] font-semibold text-[#686B78]">
                  Platform Commission
                </p>
                <div className="mt-1 flex items-center gap-2">
                  <span className="text-2xl font-extrabold tracking-tight text-[#111827] tabular-nums">
                    0%
                  </span>
                  <span className="rounded-full bg-[#00A859]/10 px-2.5 py-0.5 text-[11px] font-bold text-[#00A859]">
                    Direct Counter QR
                  </span>
                </div>
              </div>
            </div>

            <div className="overflow-hidden rounded-2xl border border-[#EAECEF] bg-white">
              {payouts.length === 0 ? (
                <p className="px-4 py-10 text-center text-[13px] text-[#686B78]">
                  No payout transfers yet.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-[13px]">
                    <thead className="sticky top-0 border-b border-[#EAECEF] bg-[#F4F5F7] text-[11px] font-bold tracking-wide text-[#686B78] uppercase">
                      <tr>
                        <th className="px-4 py-3">Reference / UTR</th>
                        <th className="px-4 py-3">Status</th>
                        <th className="px-4 py-3">Date &amp; Time</th>
                        <th className="px-4 py-3 text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EAECEF]">
                      {payouts.map((p) => (
                        <tr key={p.id} className="hover:bg-[#F9FAFB]">
                          <td className="px-4 py-3 font-mono text-[12px] font-bold text-[#111827] tabular-nums">
                            {p.pg_transfer_ref ?? p.order_id.slice(0, 8)}
                          </td>
                          <td className="px-4 py-3">
                            <span
                              className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-bold ${payoutStatusClass(
                                p.status
                              )}`}
                            >
                              {p.status}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-[12px] text-[#686B78] tabular-nums">
                            {new Date(p.created_at).toLocaleString()}
                          </td>
                          <td className="px-4 py-3 text-right font-extrabold text-[#111827] tabular-nums">
                            {formatINR(p.amount_paise)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
