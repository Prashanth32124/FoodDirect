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
  Download,
  IndianRupee,
  Info,
  LogOut,
  Printer,
  QrCode,
  RefreshCw,
  Search,
  ShoppingBag,
  Store,
  UtensilsCrossed,
  X,
} from "lucide-react";
import { ConfirmActionModal } from "@/components/admin/ConfirmActionModal";
import { BrandLogo } from "@/components/brand-logo";
import { PartnerVerificationGate } from "@/components/PartnerVerificationGate";
import type { AdminRole, PartnerApprovalStatus } from "@/types/database";
import { FoodImage } from "@/components/customer/FoodImage";
import { VegNonVegIcon } from "@/components/customer/VegNonVegIcon";
import { getDishVisualMeta } from "@/lib/food-catalog";
import { formatINR } from "@/lib/money";
import {
  filterMerchantMenuItems,
  filterMerchantOrdersByOutlet,
  filterMerchantPayoutsByOutlet,
  resolveItemVegStatus,
} from "@/lib/partner-helpers";
import {
  getPreScanSettlementCopy,
  getSettlementStatusCopy,
  isQrAlreadyScannedOrPaid,
} from "@/lib/settlement-display";
import { createClient as createSupabaseBrowserClient } from "@/lib/supabase/client";
import {
  playChimeBeep,
  requestBrowserNotificationPermission,
  sendBrowserNotification,
} from "@/lib/web-alert";

interface MeState {
  user: {
    id: string;
    phone: string;
    email?: string | null;
    full_name: string | null;
    role: string;
    driver_status?: PartnerApprovalStatus;
    driver_rejection_reason?: string | null;
    merchant_status?: PartnerApprovalStatus;
    merchant_rejection_reason?: string | null;
    admin_role?: AdminRole | null;
  };
}

interface MerchantOutlet {
  id: string;
  name: string;
  area: string;
  is_open: boolean;
  settlement_mode?: string | null;
  has_payu_child_merchant_key?: boolean | null;
  payout_account_holder?: string | null;
  payout_upi_id?: string | null;
  payout_bank_last4?: string | null;
  payout_ifsc?: string | null;
}

interface MerchantSettlementSplit {
  id: string;
  order_id: string;
  order_code?: string | null;
  restaurant_id: string;
  restaurant_name?: string | null;
  restaurant_amount_paise: number;
  restaurant_status: string;
  qr_scanned_at?: string | null;
  payu_split_ref?: string | null;
  settlement_utr?: string | null;
  settled_at?: string | null;
  created_at: string;
  updated_at?: string;
  settlement_mode?: string | null;
  has_payu_child_merchant_key?: boolean | null;
  payout_upi_id?: string | null;
  payout_bank_last4?: string | null;
  payout_ifsc?: string | null;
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
  restaurant: {
    id: string;
    name: string;
    area: string;
    settlement_mode?: string | null;
    has_payu_child_merchant_key?: boolean | null;
    payout_upi_id?: string | null;
    payout_bank_last4?: string | null;
    payout_ifsc?: string | null;
  } | null;
  settlement_split?: MerchantSettlementSplit | null;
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
  recipient_id?: string | null;
  amount_paise: number;
  pg_transfer_ref: string | null;
  status: string;
  created_at: string;
}

interface MerchantQrData {
  restaurant_id: string;
  restaurant_name: string;
  area: string;
  settlement_mode?: string | null;
  has_payu_child_merchant_key?: boolean | null;
  payout_account_holder?: string | null;
  payout_upi_id?: string | null;
  payout_bank_last4?: string | null;
  payout_ifsc?: string | null;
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

const QUICK_REJECT_REASONS = [
  "Item out of stock",
  "Kitchen closing soon",
  "High kitchen load / delay",
  "Equipment / power issue",
] as const;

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
  const [settlementSplits, setSettlementSplits] = useState<
    MerchantSettlementSplit[]
  >([]);
  const [markingReadyId, setMarkingReadyId] = useState<string | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [respondingId, setRespondingId] = useState<string | null>(null);
  const [togglingOutletId, setTogglingOutletId] = useState<string | null>(null);

  const [alertsEnabled, setAlertsEnabled] = useState(false);
  const [dismissedSoundBanner, setDismissedSoundBanner] = useState(false);
  const alertsEnabledRef = useRef(false);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const seenIncomingRef = useRef<Set<string>>(new Set());
  const ordersInFlightRef = useRef(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [rejectTarget, setRejectTarget] = useState<MerchantOrder | null>(null);
  const [rejectReason, setRejectReason] = useState<string>(QUICK_REJECT_REASONS[0]);
  const [rejectSubmitting, setRejectSubmitting] = useState(false);
  const [rejectError, setRejectError] = useState<string | null>(null);

  const [closeOutletTarget, setCloseOutletTarget] =
    useState<MerchantOutlet | null>(null);
  const [closeOutletError, setCloseOutletError] = useState<string | null>(null);

  useEffect(() => {
    alertsEnabledRef.current = alertsEnabled;
  }, [alertsEnabled]);

  useEffect(() => {
    if (!rejectTarget) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !rejectSubmitting) {
        setRejectTarget(null);
        setRejectError(null);
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [rejectTarget, rejectSubmitting]);

  const [selectedOutletId, setSelectedOutletId] = useState<string>("");
  const [qrData, setQrData] = useState<MerchantQrData | null>(null);
  const [qrLoading, setQrLoading] = useState(false);
  const [copiedQr, setCopiedQr] = useState(false);

  const [menuItems, setMenuItems] = useState<MerchantMenuItem[]>([]);
  const [menuSearch, setMenuSearch] = useState("");
  const [menuCategory, setMenuCategory] = useState("ALL");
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
      setSettlementSplits(
        (json.settlement_splits ?? []) as MerchantSettlementSplit[]
      );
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
    if (!me || me.user.merchant_status !== "APPROVED") return;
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
    if (!selectedOutletId || me?.user.merchant_status !== "APPROVED") return;
    setMenuSearch("");
    setMenuCategory("ALL");
    // Load menu early so VegNonVegIcon accurately resolves on Live Orders too
    void loadMenu(selectedOutletId);
  }, [selectedOutletId, me?.user.merchant_status, loadMenu]);

  useEffect(() => {
    if (
      tab === "qr" &&
      selectedOutletId &&
      me?.user.merchant_status === "APPROVED"
    ) {
      void loadQr(selectedOutletId);
    }
  }, [tab, selectedOutletId, me?.user.merchant_status, loadQr]);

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
    setDismissedSoundBanner(true);
    setActionMsg(
      perm === "granted"
        ? "Order alerts and sound chime enabled."
        : "Sound chime enabled."
    );
  }

  function handleToggleSoundAlerts() {
    if (alertsEnabled) {
      setAlertsEnabled(false);
      setActionMsg("Kitchen sound alerts muted.");
    } else {
      void handleEnableAlerts();
    }
  }

  async function handleRespond(
    order: MerchantOrder,
    action: "ACCEPT" | "REJECT",
    customReason?: string
  ): Promise<boolean> {
    if (action === "REJECT") {
      setRejectSubmitting(true);
      setRejectError(null);
    } else {
      setRespondingId(order.id);
    }
    setActionMsg(null);
    setError(null);
    try {
      const res = await fetch(`/api/merchant/orders/${order.id}/respond`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          ...(action === "REJECT"
            ? {
                reject_reason:
                  customReason?.trim() || "Out of stock confirmed by kitchen",
              }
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
            )} refunded to customer Refund Credits.`
      );
      if (action === "ACCEPT") setOrderFilter("preparing");
      await loadOrders();
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to respond.";
      if (action === "REJECT") {
        setRejectError(message);
      } else {
        setError(message);
      }
      await loadOrders();
      return false;
    } finally {
      setRespondingId(null);
      setRejectSubmitting(false);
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

  async function executeToggleOutlet(
    outlet: MerchantOutlet,
    nextOpen: boolean
  ): Promise<boolean> {
    setTogglingOutletId(outlet.id);
    setError(null);
    setCloseOutletError(null);
    setActionMsg(null);
    try {
      const res = await fetch(
        `/api/merchant/restaurants/${outlet.id}/status`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ is_open: nextOpen }),
        }
      );
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        const message =
          json.error ?? `Failed to mark ${outlet.name} ${nextOpen ? "Open" : "Closed"}.`;
        if (!nextOpen) setCloseOutletError(message);
        setError(message);
        return false;
      }
      setActionMsg(
        `${outlet.name} is now ${nextOpen ? "OPEN and accepting orders" : "CLOSED for new orders"}.`
      );
      await loadOrders();
      return true;
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : "Network error while updating outlet status.";
      if (!nextOpen) setCloseOutletError(message);
      setError(message);
      return false;
    } finally {
      setTogglingOutletId(null);
    }
  }

  function handleOutletToggleClick(outlet: MerchantOutlet) {
    if (outlet.is_open) {
      setCloseOutletError(null);
      setCloseOutletTarget(outlet);
    } else {
      void executeToggleOutlet(outlet, true);
    }
  }

  function handleDownloadQrPng() {
    if (!qrData) return;
    const safeSlug = qrData.restaurant_name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    const anchor = document.createElement("a");
    anchor.href = qrData.qr_data_url;
    anchor.download = `food-direct-qr-${safeSlug || qrData.restaurant_id}.png`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  }

  async function handleCopyQrPayload() {
    if (!qrData) return;
    setError(null);
    try {
      if (
        typeof navigator !== "undefined" &&
        navigator.clipboard &&
        typeof navigator.clipboard.writeText === "function"
      ) {
        await navigator.clipboard.writeText(qrData.qr_payload);
      } else {
        const textarea = document.createElement("textarea");
        textarea.value = qrData.qr_payload;
        textarea.style.position = "fixed";
        textarea.style.opacity = "0";
        document.body.appendChild(textarea);
        textarea.focus();
        textarea.select();
        const copied = document.execCommand("copy");
        textarea.remove();
        if (!copied) {
          throw new Error("Clipboard copy blocked by browser.");
        }
      }
      setCopiedQr(true);
      setTimeout(() => setCopiedQr(false), 3_000);
    } catch {
      setError(
        "Could not copy QR payload automatically. Please select and copy it manually."
      );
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
    window.location.replace("/login?next=/merchant");
  }

  const vegByName = useMemo(() => {
    const map = new Map<string, boolean>();
    for (const item of menuItems) {
      map.set(item.name.trim().toLowerCase(), item.is_veg);
    }
    return map;
  }, [menuItems]);

  const activeOutlet =
    restaurants.find((r) => r.id === selectedOutletId) ?? restaurants[0] ?? null;
  const activeOutletId = activeOutlet?.id ?? selectedOutletId ?? null;
  const isMultiBranch = restaurants.length > 1;

  const outletIncoming = useMemo(
    () => filterMerchantOrdersByOutlet(incoming, activeOutletId),
    [incoming, activeOutletId]
  );

  const outletActiveOrders = useMemo(
    () => filterMerchantOrdersByOutlet(activeOrders, activeOutletId),
    [activeOrders, activeOutletId]
  );

  const outletHistory = useMemo(
    () => filterMerchantOrdersByOutlet(history, activeOutletId),
    [history, activeOutletId]
  );

  const preparingOrders = useMemo(
    () =>
      outletActiveOrders.filter(
        (o) =>
          !o.merchant_ready_at &&
          (o.status === "CONFIRMED" || o.status === "DRIVER_ASSIGNED")
      ),
    [outletActiveOrders]
  );

  const readyOrders = useMemo(
    () =>
      outletActiveOrders.filter(
        (o) =>
          Boolean(o.merchant_ready_at) ||
          o.status === "DRIVER_AT_RESTAURANT" ||
          o.status === "QR_SCANNED_PAID" ||
          o.status === "OUT_FOR_DELIVERY"
      ),
    [outletActiveOrders]
  );

  const outletOrderIds = useMemo(() => {
    const ids = new Set<string>();
    for (const o of outletIncoming) ids.add(o.id);
    for (const o of outletActiveOrders) ids.add(o.id);
    for (const o of outletHistory) ids.add(o.id);
    return ids;
  }, [outletIncoming, outletActiveOrders, outletHistory]);

  const outletPayouts = useMemo(
    () =>
      filterMerchantPayoutsByOutlet(payouts, activeOutletId, outletOrderIds),
    [payouts, activeOutletId, outletOrderIds]
  );

  const outletSettlementSplits = useMemo(
    () =>
      activeOutletId
        ? settlementSplits.filter((s) => s.restaurant_id === activeOutletId)
        : settlementSplits,
    [settlementSplits, activeOutletId]
  );

  const outletPreScanCopy = useMemo(
    () => getPreScanSettlementCopy(activeOutlet ?? undefined),
    [activeOutlet]
  );

  const todaySettledPaise = useMemo(() => {
    const todayIst = getTodayIstDateString();
    let total = 0;
    const seenOrders = new Set<string>();
    for (const s of outletSettlementSplits) {
      const settledDate = s.settled_at ?? "";
      if (
        s.restaurant_status === "SETTLED" &&
        settledDate &&
        getIstDateString(settledDate) === todayIst
      ) {
        total += s.restaurant_amount_paise;
        seenOrders.add(s.order_id);
      }
    }
    for (const p of outletPayouts) {
      if (
        !seenOrders.has(p.order_id) &&
        (p.status === "SUCCESS" || p.status === "MANUAL_PAID") &&
        getIstDateString(p.created_at) === todayIst
      ) {
        total += p.amount_paise;
      }
    }
    return total;
  }, [outletPayouts, outletSettlementSplits]);

  const ordersFulfilled = useMemo(
    () => outletHistory.filter((h) => h.status === "DELIVERED").length,
    [outletHistory]
  );

  const menuCategories = useMemo(() => {
    const set = new Set<string>();
    for (const item of menuItems) {
      if (item.category?.trim()) set.add(item.category.trim());
    }
    return ["ALL", ...Array.from(set)];
  }, [menuItems]);

  const filteredMenuItems = useMemo(
    () =>
      filterMerchantMenuItems(menuItems, {
        search: menuSearch,
        category: menuCategory,
      }),
    [menuItems, menuSearch, menuCategory]
  );

  const otherBranchIncomingCount = Math.max(
    0,
    incoming.length - outletIncoming.length
  );

  if (!authLoaded) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-white text-sm font-medium text-[#686B78]">
        Loading Food Direct Partner...
      </div>
    );
  }

  if (!me) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-white px-4 text-[#111827]">
        <div className="w-full max-w-md space-y-4 rounded-2xl border border-[#EAECEF] bg-white p-6 text-center">
          <div className="mx-auto flex size-12 items-center justify-center rounded-full bg-[#F4F5F7] text-[#111827]">
            <Store className="size-6 text-[#00A859]" />
          </div>
          <h1 className="text-xl font-extrabold tracking-tight text-[#111827]">
            Food Direct Partner — Restaurant
          </h1>
          <p className="text-[13px] leading-relaxed text-[#686B78]">
            {devBypassEnabled
              ? "Sign in with your partner kitchen phone number (+919000000004) to confirm live orders, toggle menu availability, and display your Counter QR."
              : "Sign in with your registered partner kitchen account to apply or manage live orders."}
          </p>
          <Link
            href="/login?next=/merchant"
            className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#00A859] px-4 text-sm font-bold text-white hover:bg-[#008F4C]"
          >
            <span>Sign In as Merchant</span>
            <ArrowRight className="size-4" />
          </Link>
        </div>
      </div>
    );
  }

  if (me.user.merchant_status !== "APPROVED") {
    return (
      <PartnerVerificationGate
        partnerType="MERCHANT"
        status={me.user.merchant_status ?? "NOT_APPLIED"}
        rejectionReason={me.user.merchant_rejection_reason}
        userLabel={me.user.full_name ?? me.user.email ?? me.user.phone}
        onRefresh={loadMe}
        onSignOut={handleSignOut}
      />
    );
  }

  const displayedOrders =
    orderFilter === "new"
      ? outletIncoming
      : orderFilter === "preparing"
        ? preparingOrders
        : orderFilter === "ready"
          ? readyOrders
          : outletHistory;

  return (
    <div className="min-h-dvh bg-white text-[#111827]">
      {/* Clean Sticky Header */}
      <header className="sticky top-0 z-20 border-b border-[#EAECEF] bg-white print:hidden">
        <div className="mx-auto max-w-6xl px-4">
          {/* Row 1: Restaurant Name + Open/Closed Toggle + Actions */}
          <div className="flex h-16 items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2.5">
              <BrandLogo size={36} priority />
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
              <Link
                href="/app"
                className="hidden h-8 items-center gap-1 rounded-full border border-[#EAECEF] bg-white px-2.5 text-[12px] font-bold text-[#111827] hover:bg-[#F4F5F7] sm:inline-flex"
              >
                <ShoppingBag className="size-3.5 text-[#00A859]" />
                <span>Customer</span>
              </Link>
              {activeOutlet && (
                <button
                  type="button"
                  disabled={togglingOutletId === activeOutlet.id}
                  onClick={() => handleOutletToggleClick(activeOutlet)}
                  className={`inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[12px] font-bold transition-colors disabled:opacity-60 ${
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
                onClick={handleToggleSoundAlerts}
                aria-label={
                  alertsEnabled
                    ? "Mute kitchen sound alerts"
                    : "Enable kitchen sound alerts"
                }
                title={
                  alertsEnabled
                    ? "Sound alerts ON — click to mute"
                    : "Enable sound alerts"
                }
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
                badge: outletIncoming.length > 0 ? outletIncoming.length : null,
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

      <main className="mx-auto max-w-6xl space-y-5 px-4 py-5 print:max-w-none print:space-y-0 print:p-0">
        {!alertsEnabled && !dismissedSoundBanner && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-[13px] print:hidden">
            <div className="flex items-center gap-2 font-semibold text-amber-900">
              <Bell className="size-4 shrink-0 text-amber-700" />
              <span>
                Sound alerts are off. Enable chimes so you never miss a paid
                order.
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleEnableAlerts()}
                className="h-8 rounded-lg bg-[#00A859] px-3 text-[12px] font-bold text-white hover:bg-[#008F4C]"
              >
                Enable Sound Alerts
              </button>
              <button
                type="button"
                onClick={() => setDismissedSoundBanner(true)}
                aria-label="Dismiss sound alert prompt"
                className="rounded-full p-1 text-amber-800 hover:bg-amber-100"
              >
                <X className="size-3.5" />
              </button>
            </div>
          </div>
        )}

        {isMultiBranch && otherBranchIncomingCount > 0 && (
          <div className="flex items-center gap-2 rounded-xl border border-[#FF2E7E]/30 bg-[#FF2E7E]/5 px-4 py-2.5 text-[12px] font-bold text-[#FF2E7E] print:hidden">
            <BellRing className="size-4 shrink-0" />
            <span>
              {otherBranchIncomingCount} new order
              {otherBranchIncomingCount > 1 ? "s" : ""} waiting at another
              branch — switch outlet above to respond.
            </span>
          </div>
        )}

        {actionMsg && (
          <div className="flex items-center gap-2 rounded-xl border border-[#1BA672]/25 bg-[#1BA672]/10 px-4 py-3 text-[13px] font-semibold text-[#111827] print:hidden">
            <CheckCircle2 className="size-4 shrink-0 text-[#1BA672]" />
            <span>{actionMsg}</span>
          </div>
        )}

        {error && (
          <div className="flex items-center gap-2 rounded-xl border border-[#D32F2F]/25 bg-[#D32F2F]/5 px-4 py-3 text-[13px] font-semibold text-[#D32F2F] print:hidden">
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
                    count: outletIncoming.length,
                    urgent: outletIncoming.length > 0,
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
                    count: outletHistory.length,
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
                            const vegStatus = resolveItemVegStatus(
                              vegByName,
                              item.item_name_snapshot
                            );
                            const linePaise =
                              (item.unit_base_price_paise ??
                                item.unit_price_paise) * item.qty;
                            return (
                              <li
                                key={item.id}
                                className="flex items-center justify-between gap-2 text-[13px]"
                              >
                                <span className="flex min-w-0 items-center gap-2 font-semibold text-[#111827]">
                                  {vegStatus !== null ? (
                                    <VegNonVegIcon isVeg={vegStatus} size={14} />
                                  ) : (
                                    <span
                                      className="inline-block size-2.5 shrink-0 rounded-full bg-[#CBD5E1]"
                                      title="Dietary indicator unavailable"
                                      aria-hidden="true"
                                    />
                                  )}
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
                              onClick={() => {
                                setRejectError(null);
                                setRejectReason(QUICK_REJECT_REASONS[0]);
                                setRejectTarget(order);
                              }}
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
                          (() => {
                            const orderSplit = order.settlement_split ?? null;
                            const scannedOrPaid = isQrAlreadyScannedOrPaid({
                              orderStatus: order.status,
                              qrScannedAt: orderSplit?.qr_scanned_at ?? null,
                              splitStatus: orderSplit?.restaurant_status ?? null,
                            });
                            if (scannedOrPaid) {
                              const copy = getSettlementStatusCopy({
                                order_status: order.status,
                                qr_scanned_at: orderSplit?.qr_scanned_at ?? null,
                                settlement_mode:
                                  orderSplit?.settlement_mode ??
                                  order.restaurant?.settlement_mode ??
                                  "ledger_manual",
                                has_payu_child_merchant_key:
                                  orderSplit?.has_payu_child_merchant_key ??
                                  order.restaurant?.has_payu_child_merchant_key ??
                                  false,
                                payout_upi_id:
                                  orderSplit?.payout_upi_id ??
                                  order.restaurant?.payout_upi_id ??
                                  null,
                                payout_bank_last4:
                                  orderSplit?.payout_bank_last4 ??
                                  order.restaurant?.payout_bank_last4 ??
                                  null,
                                payout_ifsc:
                                  orderSplit?.payout_ifsc ??
                                  order.restaurant?.payout_ifsc ??
                                  null,
                                payu_split_ref:
                                  orderSplit?.payu_split_ref ?? null,
                                restaurant_status:
                                  orderSplit?.restaurant_status ?? null,
                                settlement_utr:
                                  orderSplit?.settlement_utr ?? null,
                                settled_at: orderSplit?.settled_at ?? null,
                              });
                              return (
                                <div className="space-y-1">
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <span className="rounded-full bg-[#1BA672]/10 px-2.5 py-1 text-[11px] font-bold text-[#0F8A65]">
                                      {order.status === "OUT_FOR_DELIVERY"
                                        ? "Picked Up"
                                        : "QR Verified"}
                                    </span>
                                    <span
                                      className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold ${
                                        orderSplit?.restaurant_status === "SETTLED"
                                          ? "bg-[#00A859]/10 text-[#008F4C]"
                                          : "bg-[#FEF3C7] text-[#92400E]"
                                      }`}
                                    >
                                      {copy.badgeLabel}
                                    </span>
                                  </div>
                                  <p className="text-[11px] text-[#686B78]">
                                    {copy.detail}
                                  </p>
                                </div>
                              );
                            }
                            return (
                              <div className="flex items-center justify-between gap-2">
                                <span className="rounded-full bg-[#1BA672]/10 px-2.5 py-1 text-[11px] font-bold text-[#1BA672]">
                                  {order.status === "DRIVER_AT_RESTAURANT"
                                    ? "Rider at Counter"
                                    : "Ready for Pickup"}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => setTab("qr")}
                                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#EAECEF] bg-white px-3 text-[12px] font-bold text-[#111827] hover:bg-[#F4F5F7]"
                                >
                                  <QrCode className="size-3.5 text-[#00A859]" />
                                  <span>Show Pickup QR</span>
                                </button>
                              </div>
                            );
                          })()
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
            <div className="mx-auto max-w-md rounded-2xl border border-[#EAECEF] bg-white p-6 text-center print:max-w-[420px] print:border-0 print:p-0 print:shadow-none">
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
                    {getPreScanSettlementCopy(qrData).merchantQrHint}
                  </p>

                  <div className="flex flex-wrap gap-2 print:hidden">
                    <button
                      type="button"
                      onClick={() => void handleCopyQrPayload()}
                      className="inline-flex h-10 min-w-[110px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-[#EAECEF] bg-white px-3 text-[12px] font-bold text-[#111827] hover:bg-[#F4F5F7]"
                    >
                      <Copy className="size-3.5" />
                      <span>{copiedQr ? "Copied QR" : "Copy Payload"}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleDownloadQrPng}
                      className="inline-flex h-10 min-w-[110px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-[#EAECEF] bg-white px-3 text-[12px] font-bold text-[#111827] hover:bg-[#F4F5F7]"
                    >
                      <Download className="size-3.5" />
                      <span>Download PNG</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => window.print()}
                      className="inline-flex h-10 min-w-[110px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#00A859] px-3 text-[12px] font-bold text-white hover:bg-[#008F4C]"
                    >
                      <Printer className="size-3.5" />
                      <span>Print QR</span>
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Recent QR-Verified Pickup Settlements */}
            <div className="mx-auto max-w-2xl overflow-hidden rounded-2xl border border-[#EAECEF] bg-white print:hidden">
              <div className="border-b border-[#EAECEF] bg-[#F4F5F7] px-4 py-3">
                <h3 className="text-[13px] font-extrabold text-[#111827]">
                  Recent QR-Verified Pickup Settlements
                </h3>
              </div>
              {outletSettlementSplits.length === 0 && outletPayouts.length === 0 ? (
                <p className="px-4 py-8 text-center text-[13px] text-[#686B78]">
                  No QR-verified settlements recorded yet for this outlet.
                </p>
              ) : (
                <div className="divide-y divide-[#EAECEF]">
                  {outletSettlementSplits.slice(0, 8).map((s) => {
                    const copy = getSettlementStatusCopy({
                      settlement_mode: s.settlement_mode,
                      has_payu_child_merchant_key: s.has_payu_child_merchant_key,
                      payout_upi_id: s.payout_upi_id,
                      payout_bank_last4: s.payout_bank_last4,
                      payout_ifsc: s.payout_ifsc,
                      payu_split_ref: s.payu_split_ref,
                      restaurant_status: s.restaurant_status,
                      settlement_utr: s.settlement_utr,
                      settled_at: s.settled_at,
                    });
                    return (
                      <div
                        key={s.id}
                        className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-[13px]"
                      >
                        <div className="min-w-0">
                          <p className="font-mono text-[12px] font-bold text-[#111827] tabular-nums">
                            {s.order_code ?? s.order_id.slice(0, 8)}
                            {copy.refLabel ? ` • ${copy.refLabel}` : ""}
                          </p>
                          <p className="text-[11px] text-[#686B78]">
                            {copy.detail}
                          </p>
                          <p className="text-[10px] text-[#686B78] tabular-nums">
                            {s.settled_at
                              ? `Settled: ${new Date(s.settled_at).toLocaleString()}`
                              : new Date(s.created_at).toLocaleString()}
                          </p>
                        </div>
                        <div className="flex items-center gap-3">
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                              s.restaurant_status === "SETTLED"
                                ? "bg-[#1BA672]/10 text-[#1BA672]"
                                : s.restaurant_status === "REFUNDED_REVERSED"
                                  ? "bg-[#D32F2F]/10 text-[#D32F2F]"
                                  : "bg-[#FEF3C7] text-[#92400E]"
                            }`}
                          >
                            {copy.badgeLabel}
                          </span>
                          <span className="font-extrabold text-[#1BA672] tabular-nums">
                            {formatINR(s.restaurant_amount_paise)}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                  {outletSettlementSplits.length === 0 &&
                    outletPayouts.slice(0, 8).map((p) => (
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
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-[17px] font-extrabold tracking-tight text-[#111827]">
                Menu Availability{" "}
                <span className="text-[13px] font-semibold text-[#686B78] tabular-nums">
                  ({filteredMenuItems.length} of {menuItems.length} dishes)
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

            <div className="flex items-start gap-2 rounded-xl border border-[#EAECEF] bg-[#F4F5F7] px-3.5 py-2.5 text-[12px] text-[#4B5563]">
              <Info className="mt-0.5 size-4 shrink-0 text-[#00A859]" />
              <p>
                Toggle <strong>In Stock / Out of Stock</strong> anytime here. To
                preserve verified 100% dine-in menu pricing, adding dishes or
                updating prices is managed by the Food Direct Ops team.
              </p>
            </div>

            <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="relative w-full sm:w-72">
                <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-[#686B78]" />
                <input
                  type="text"
                  value={menuSearch}
                  onChange={(e) => setMenuSearch(e.target.value)}
                  aria-label="Search merchant menu"
                  placeholder="Search dishes or categories..."
                  className="h-9 w-full rounded-xl bg-[#F4F5F7] pl-9 pr-3 text-[12px] font-medium text-[#111827] placeholder:text-[#686B78] focus:outline-none focus:ring-2 focus:ring-[#00A859]/30"
                />
              </div>

              {menuCategories.length > 2 && (
                <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto">
                  {menuCategories.map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setMenuCategory(cat)}
                      className={`h-8 shrink-0 rounded-full px-3 text-[11px] font-bold transition-colors ${
                        menuCategory === cat
                          ? "bg-[#111827] text-white"
                          : "border border-[#EAECEF] bg-white text-[#686B78] hover:text-[#111827]"
                      }`}
                    >
                      {cat === "ALL" ? "All Categories" : cat}
                    </button>
                  ))}
                </div>
              )}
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
              ) : filteredMenuItems.length === 0 ? (
                <p className="px-4 py-12 text-center text-[13px] text-[#686B78]">
                  No dishes match your search or category filter.
                </p>
              ) : (
                <div className="divide-y divide-[#EAECEF]">
                  {filteredMenuItems.map((item) => {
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
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <span className="text-2xl font-extrabold tracking-tight text-[#111827] tabular-nums">
                    0%
                  </span>
                  <span className="rounded-full bg-[#00A859]/10 px-2.5 py-0.5 text-[11px] font-bold text-[#00A859]">
                    {outletPreScanCopy.modeLabel}
                  </span>
                </div>
                <p className="mt-1 text-[11px] text-[#686B78]">
                  Destination: {outletPreScanCopy.destination}
                </p>
              </div>
            </div>

            {outletSettlementSplits.length > 0 && (
              <div className="overflow-hidden rounded-2xl border border-[#EAECEF] bg-white">
                <div className="border-b border-[#EAECEF] bg-[#F4F5F7] px-4 py-3">
                  <h3 className="text-[13px] font-extrabold text-[#111827]">
                    Pickup QR Settlement Ledger
                  </h3>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-[13px]">
                    <thead className="border-b border-[#EAECEF] bg-[#F4F5F7]/60 text-[11px] font-bold tracking-wide text-[#686B78] uppercase">
                      <tr>
                        <th className="px-4 py-3">Order</th>
                        <th className="px-4 py-3">Status &amp; Details</th>
                        <th className="px-4 py-3">Reference / UTR</th>
                        <th className="px-4 py-3">Settled At</th>
                        <th className="px-4 py-3 text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EAECEF]">
                      {outletSettlementSplits.map((s) => {
                        const copy = getSettlementStatusCopy({
                          settlement_mode: s.settlement_mode,
                          has_payu_child_merchant_key:
                            s.has_payu_child_merchant_key,
                          payout_upi_id: s.payout_upi_id,
                          payout_bank_last4: s.payout_bank_last4,
                          payout_ifsc: s.payout_ifsc,
                          payu_split_ref: s.payu_split_ref,
                          restaurant_status: s.restaurant_status,
                          settlement_utr: s.settlement_utr,
                          settled_at: s.settled_at,
                        });
                        return (
                          <tr key={s.id} className="hover:bg-[#F9FAFB]">
                            <td className="px-4 py-3 font-mono text-[12px] font-bold text-[#111827] tabular-nums">
                              {s.order_code ?? s.order_id.slice(0, 8)}
                            </td>
                            <td className="px-4 py-3">
                              <span
                                className={`inline-flex rounded-full px-2.5 py-0.5 text-[10px] font-bold ${
                                  s.restaurant_status === "SETTLED"
                                    ? "bg-[#1BA672]/10 text-[#1BA672]"
                                    : s.restaurant_status === "REFUNDED_REVERSED"
                                      ? "bg-[#D32F2F]/10 text-[#D32F2F]"
                                      : "bg-[#FEF3C7] text-[#92400E]"
                                }`}
                              >
                                {copy.badgeLabel}
                              </span>
                              <p className="mt-1 text-[11px] text-[#686B78]">
                                {copy.detail}
                              </p>
                            </td>
                            <td className="px-4 py-3 font-mono text-[12px] text-[#111827] tabular-nums">
                              {copy.refLabel ?? "—"}
                            </td>
                            <td className="px-4 py-3 text-[12px] text-[#686B78] tabular-nums">
                              {s.settled_at
                                ? new Date(s.settled_at).toLocaleString()
                                : "Pending"}
                            </td>
                            <td className="px-4 py-3 text-right font-extrabold text-[#111827] tabular-nums">
                              {formatINR(s.restaurant_amount_paise)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            <div className="overflow-hidden rounded-2xl border border-[#EAECEF] bg-white">
              {outletPayouts.length === 0 ? (
                <p className="px-4 py-10 text-center text-[13px] text-[#686B78]">
                  No payout transfers yet for this outlet.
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
                      {outletPayouts.map((p) => (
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

      {/* Reject Order Confirmation Modal with Quick Reason Chips */}
      {rejectTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 print:hidden"
          onClick={() => {
            if (!rejectSubmitting) {
              setRejectTarget(null);
              setRejectError(null);
            }
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="merchant-reject-modal-title"
            onClick={(e) => e.stopPropagation()}
            className="max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-2xl border border-[#EAECEF] bg-white p-5 shadow-xl"
          >
            <div className="flex items-start justify-between gap-3 border-b border-[#EAECEF] pb-3">
              <div>
                <h3
                  id="merchant-reject-modal-title"
                  className="text-[16px] font-extrabold text-[#111827]"
                >
                  Reject Order {rejectTarget.order_code}
                </h3>
                <p className="mt-0.5 text-[12px] text-[#686B78]">
                  Customer receives an instant{" "}
                  <strong className="text-[#111827]">
                    {formatINR(rejectTarget.total_paise)}
                  </strong>{" "}
                  Refund Credit.
                </p>
              </div>
              <button
                type="button"
                disabled={rejectSubmitting}
                onClick={() => {
                  setRejectTarget(null);
                  setRejectError(null);
                }}
                aria-label="Close reject modal"
                className="rounded-full p-1 text-[#686B78] hover:bg-[#F4F5F7] disabled:opacity-50"
              >
                <X className="size-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3">
              <p className="text-[12px] font-bold text-[#111827]">
                Select a quick reason
              </p>
              <div className="flex flex-wrap gap-1.5">
                {QUICK_REJECT_REASONS.map((chip) => {
                  const selected = rejectReason === chip;
                  return (
                    <button
                      key={chip}
                      type="button"
                      disabled={rejectSubmitting}
                      onClick={() => setRejectReason(chip)}
                      className={`rounded-full border px-3 py-1.5 text-[11px] font-bold transition-colors ${
                        selected
                          ? "border-[#D32F2F] bg-[#D32F2F] text-white"
                          : "border-[#EAECEF] bg-[#F4F5F7] text-[#111827] hover:border-[#D32F2F]/40"
                      }`}
                    >
                      {chip}
                    </button>
                  );
                })}
              </div>

              <div>
                <label
                  htmlFor="merchant-reject-reason"
                  className="mb-1 block text-[12px] font-bold text-[#111827]"
                >
                  Rejection Reason
                </label>
                <textarea
                  id="merchant-reject-reason"
                  rows={2}
                  maxLength={250}
                  value={rejectReason}
                  onChange={(e) => setRejectReason(e.target.value)}
                  placeholder="Enter reason for rejecting this order..."
                  className="w-full rounded-xl border border-[#EAECEF] bg-[#F4F5F7] px-3 py-2 text-[13px] text-[#111827] placeholder:text-[#686B78] focus:border-[#00A859] focus:bg-white focus:outline-none"
                />
              </div>

              {rejectError && (
                <div className="rounded-xl border border-[#D32F2F]/25 bg-[#D32F2F]/5 px-3 py-2 text-[12px] font-semibold text-[#D32F2F]">
                  {rejectError}
                </div>
              )}

              <div className="flex flex-wrap justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={rejectSubmitting}
                  onClick={() => {
                    setRejectTarget(null);
                    setRejectError(null);
                  }}
                  className="h-10 rounded-xl border border-[#EAECEF] bg-white px-4 text-[13px] font-semibold text-[#111827] hover:bg-[#F4F5F7]"
                >
                  Keep Order
                </button>
                <button
                  type="button"
                  disabled={rejectSubmitting || !rejectReason.trim()}
                  onClick={async () => {
                    const ok = await handleRespond(
                      rejectTarget,
                      "REJECT",
                      rejectReason.trim()
                    );
                    if (ok) {
                      setRejectTarget(null);
                      setRejectError(null);
                    }
                  }}
                  className="h-10 rounded-xl bg-[#D32F2F] px-4 text-[13px] font-bold text-white hover:bg-[#B71C1C] disabled:opacity-50"
                >
                  {rejectSubmitting ? "Rejecting..." : "Confirm Reject"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Close Outlet Confirmation Modal */}
      {closeOutletTarget && (
        <ConfirmActionModal
          open
          title="Close Outlet for New Orders?"
          description="Customers will temporarily see this kitchen as Closed and won't be able to place new orders until you reopen it."
          details={[
            { label: "Outlet", value: closeOutletTarget.name },
            { label: "Area", value: closeOutletTarget.area },
          ]}
          confirmLabel="Close Outlet"
          tone="danger"
          submitting={togglingOutletId === closeOutletTarget.id}
          error={closeOutletError}
          onCancel={() => {
            if (!togglingOutletId) {
              setCloseOutletTarget(null);
              setCloseOutletError(null);
            }
          }}
          onConfirm={async () => {
            const ok = await executeToggleOutlet(closeOutletTarget, false);
            if (ok) {
              setCloseOutletTarget(null);
            }
          }}
        />
      )}
    </div>
  );
}
