"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  BellRing,
  Bike,
  Briefcase,
  CheckCircle2,
  ChevronDown,
  Clock,
  Headphones,
  Home,
  KeyRound,
  Loader2,
  LogOut,
  MapPin,
  MessageCircle,
  Minus,
  Navigation,
  Pencil,
  Phone,
  Plus,
  Printer,
  ReceiptText,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  ShoppingBag,
  Store,
  Trash2,
  User,
  Wallet,
  X,
  XCircle,
} from "lucide-react";
import { BrandLogo } from "@/components/brand-logo";
import { ActiveOrderStickyBanner } from "@/components/customer/ActiveOrderStickyBanner";
import { CravingCarousel } from "@/components/customer/CravingCarousel";
import {
  DeliveryAddressForm,
  type AddressVerificationState,
  type StructuredAddressDraft,
} from "@/components/customer/DeliveryAddressForm";
import { EditProfileModal } from "@/components/customer/EditProfileModal";
import {
  FilterPills,
  type FilterKey,
  type SortMode,
} from "@/components/customer/FilterPills";
import { HelpSupportModal } from "@/components/customer/HelpSupportModal";
import { LiveOrderMap } from "@/components/customer/LiveOrderMap";
import {
  RefundTrackerCard,
  type RefundTicketSummary,
} from "@/components/customer/RefundTrackerCard";
import {
  RestaurantCard,
  type RestaurantCardData,
} from "@/components/customer/RestaurantCard";
import {
  RestaurantMenuView,
  type CartEntry,
  type MenuDishItem,
} from "@/components/customer/RestaurantMenuView";
import { WhatsAppVerifyModal } from "@/components/customer/WhatsAppVerifyModal";
import {
  canConfirmBrowsingLocation,
  isIndianDoorNumber,
  seedCheckoutAddressDraft,
  shouldRenderCheckoutBillSummary,
} from "@/lib/address-form-helpers";
import { WithdrawalRequestsPanel } from "@/components/wallet/WithdrawalRequestsPanel";
import {
  clearSavedCustomerLocation,
  composeFullAddress,
  deleteSavedLabeledAddress,
  detectPresentAddress,
  loadSavedCustomerLocation,
  loadSavedLabeledAddresses,
  PILOT_CENTER_LAT,
  PILOT_CENTER_LNG,
  PILOT_RADIUS_METERS,
  reverseGeocodeInBrowser,
  saveCustomerLocation,
  upsertSavedLabeledAddress,
  type CustomerLocation,
  type SavedAddressLabel,
  type SavedLabeledAddress,
} from "@/lib/browser-geo";
import {
  isNullIsland,
  validateStructuredDeliveryAddress,
} from "@/lib/delivery-address";
import { CRAVINGS } from "@/lib/food-catalog";
import { haversineDistanceMeters } from "@/lib/geo";
import { formatINR, rupeesToPaise } from "@/lib/money";
import {
  buildReorderCartItems,
  formatCancelStageLabel,
  formatLedgerEntryPresentation,
  formatLedgerSignedAmount,
  formatOrderStatusLabel,
  isActiveOrderStatus,
} from "@/lib/order-display-helpers";
import { fetchOrderingHoursClient } from "@/lib/ordering-hours-client";
import {
  filterAndSortRestaurants,
  hasActiveDiscoveryControls,
} from "@/lib/restaurant-discovery";
import {
  ACTIVE_BANNER_STATUSES,
  sanitizeTelHref,
} from "@/lib/orders/privacy";
import { computeCheckoutWalletState } from "@/lib/checkout-helpers";
import {
  openAndVerifyPayuBoltCheckout,
  preloadPayuBoltSdk,
  type PayuBoltPayload,
} from "@/lib/payu-bolt-client";
import { openAndVerifyRazorpayCheckout } from "@/lib/razorpay-checkout";
import { createClient as createSupabaseBrowserClient } from "@/lib/supabase/client";
import {
  buildSupportWhatsAppUrl,
  PRIMARY_SUPPORT_PHONE,
  PRIMARY_SUPPORT_TEL,
} from "@/lib/support-constants";
import {
  playChimeBeep,
  requestBrowserNotificationPermission,
  sendBrowserNotification,
} from "@/lib/web-alert";
import type { OrderStatus } from "@/types/database";

interface LocationPreset {
  label: string;
  address: string;
  lat: number;
  lng: number;
}

const PILOT_PRESETS: LocationPreset[] = [
  {
    label: "Benz Circle",
    address: "MG Road, Benz Circle, Vijayawada",
    lat: 16.4971,
    lng: 80.656,
  },
  {
    label: "Labbipet",
    address: "Tikkle Road, Labbipet, Vijayawada",
    lat: 16.5018,
    lng: 80.6485,
  },
  {
    label: "Patamata",
    address: "High School Road, Patamata, Vijayawada",
    lat: 16.4932,
    lng: 80.6625,
  },
  {
    label: "Bhavanipuram",
    address: "Bhavanipuram Main Road, Vijayawada",
    lat: 16.5269,
    lng: 80.588,
  },
  {
    label: "Poranki",
    address: "Bandar Road, Poranki, Vijayawada",
    lat: 16.475,
    lng: 80.706,
  },
];

interface MeState {
  user: {
    id: string;
    phone: string;
    email?: string | null;
    full_name: string | null;
    role: string;
    phone_verified?: boolean;
    can_use_customer?: boolean;
    driver_status?: string;
    driver_rejection_reason?: string | null;
    merchant_status?: string;
    merchant_rejection_reason?: string | null;
    admin_role?: "ADMIN" | "SUPER_ADMIN" | null;
  };
  wallet: {
    cached_balance_paise: number;
    held_balance_paise: number;
  };
}

interface ServerQuote {
  restaurant_id: string;
  restaurant_name: string;
  distance_meters: number;
  estimated_mins: number;
  food_subtotal_paise: number;
  delivery_fee_paise: number;
  platform_fee_paise: number;
  tip_paise?: number;
  total_paise: number;
}

interface OrderSummary {
  id: string;
  order_code: string;
  driver_id?: string | null;
  status: string;
  delivery_address?: string | null;
  delivery_lat?: number;
  delivery_lng?: number;
  distance_meters?: number;
  wallet_used_paise: number;
  upi_paid_paise: number;
  total_paise: number;
  delivery_otp: string | null;
  driver_arrived_at?: string | null;
  pickup_bill_photo_url?: string | null;
  handover_photo_url?: string | null;
  all_items_confirmed?: boolean;
  handover_mode?: string | null;
  otp_unlocked_at?: string | null;
  driver_name?: string | null;
  driver_phone?: string | null;
  item_count: number;
  created_at: string;
  restaurant: {
    id: string;
    name: string;
    area: string;
    lat?: number;
    lng?: number;
  } | null;
}

interface TaxInvoicePayload {
  invoice_number: string;
  order_code: string;
  issued_at: string;
  operator_legal_name?: string;
  operator_trade_name?: string;
  udyam_number?: string;
  operator_gstin?: string;
  place_of_supply?: string;
  food_sac_code?: string;
  delivery_sac_code?: string;
  platform_fee_sac_code?: string;
  restaurant_name: string;
  restaurant_area: string;
  delivery_address: string;
  items: Array<{
    name: string;
    qty: number;
    taxable_paise: number;
    gst_paise: number;
    total_paise: number;
  }>;
  delivery: {
    taxable_paise: number;
    gst_paise: number;
    total_paise: number;
  };
  platform_fee_paise: number;
  total_taxable_paise: number;
  food_cgst_paise: number;
  food_sgst_paise: number;
  delivery_cgst_paise: number;
  delivery_sgst_paise: number;
  cgst_paise: number;
  sgst_paise: number;
  total_gst_paise: number;
  grand_total_paise: number;
  section_9_5_note: string;
}

interface OrderDetailPayload {
  order: {
    id: string;
    order_code: string;
    driver_id: string | null;
    status: string;
    delivery_address: string;
    delivery_lat: number;
    delivery_lng: number;
    food_subtotal_paise: number;
    delivery_fee_paise: number;
    platform_fee_paise: number;
    tip_paise?: number;
    wallet_used_paise: number;
    upi_paid_paise: number;
    total_paise: number;
    delivery_otp: string | null;
    otp_type?: string | null;
    merchant_ready_at?: string | null;
    driver_arrived_at?: string | null;
    pickup_bill_photo_url?: string | null;
    handover_photo_url?: string | null;
    dispute_open_bag_photo_url?: string | null;
    all_items_confirmed?: boolean;
    handover_mode?: string | null;
    otp_unlocked_at?: string | null;
    otp_verified_at?: string | null;
    doorstep_dispute_json?: {
      action: "PARTIAL_REFUND" | "FULL_REJECT";
      affected_items: Array<{ item_name: string; qty: number }>;
    } | null;
    driver_name?: string | null;
    driver_phone?: string | null;
    cancel_stage: string | null;
    created_at: string;
  };
  items: Array<{
    id: string;
    menu_item_id?: string | null;
    item_name_snapshot: string;
    qty: number;
    unit_price_paise: number;
  }>;
  restaurant: {
    id: string;
    name: string;
    area: string;
    lat?: number;
    lng?: number;
  } | null;
  driver_location?: {
    lat: number;
    lng: number;
    heading: number | null;
    updated_at: string | null;
    is_stale: boolean;
  } | null;
  cancel_policy: {
    can_cancel: boolean;
    stage: "STAGE_1_FREE" | "STAGE_2_PENALTY" | "LOCKED";
    estimated_refund_paise: number;
    cancellation_fee_paise?: number;
    driver_travel_comp_paise: number;
    restaurant_food_retained_paise: number;
    delay_90m_unlocked?: boolean;
    summary: string;
  };
  refund_tickets?: RefundTicketSummary[];
  tax_invoice?: TaxInvoicePayload;
}

interface WalletPayload {
  cached_balance_paise: number;
  held_balance_paise: number;
  payment_mode?: "mock" | "sandbox" | "live";
  payment_provider?: "payu" | "razorpay" | "instamojo" | "cashfree";
  wallet_topup_enabled?: boolean;
  ledger: Array<{
    id: string;
    entry_type: string;
    amount_paise: number;
    balance_after_paise: number;
    note: string | null;
    idempotency_key?: string | null;
    withdrawal_status?: string | null;
    withdrawal_type?: string | null;
    payu_request_id?: string | null;
    created_at: string;
  }>;
}

const CART_STORAGE_KEY = "fd_customer_cart_v1";

interface SavedCartPayload {
  rest: { id: string; name: string };
  items: CartEntry[];
}

function loadSavedCart(): SavedCartPayload | null {
  try {
    const raw = window.localStorage.getItem(CART_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedCartPayload>;
    if (
      !parsed.rest ||
      typeof parsed.rest.id !== "string" ||
      typeof parsed.rest.name !== "string" ||
      !Array.isArray(parsed.items)
    ) {
      return null;
    }
    const cleanItems: CartEntry[] = parsed.items
      .filter(
        (i): i is CartEntry =>
          Boolean(i) &&
          typeof i.menu_item_id === "string" &&
          typeof i.name === "string" &&
          typeof i.dine_in_price_paise === "number" &&
          typeof i.is_veg === "boolean" &&
          typeof i.qty === "number" &&
          Number.isFinite(i.qty) &&
          i.qty >= 1
      )
      .map((i) => ({ ...i, qty: Math.min(50, Math.floor(i.qty)) }));
    if (cleanItems.length === 0) return null;
    return { rest: { id: parsed.rest.id, name: parsed.rest.name }, items: cleanItems };
  } catch {
    return null;
  }
}

function saveCartToStorage(rest: { id: string; name: string }, items: CartEntry[]) {
  try {
    window.localStorage.setItem(CART_STORAGE_KEY, JSON.stringify({ rest, items }));
  } catch {
    // Ignore storage quota errors
  }
}

function clearSavedCart() {
  try {
    window.localStorage.removeItem(CART_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

function makeClientIdempotencyKey(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

const TERMINAL_STATUSES = new Set([
  "DELIVERED",
  "CANCELLED_FREE",
  "CANCELLED_POST_ACCEPT",
]);

const PROGRESS_STEPS = [
  { key: "paid", label: "Order Paid" },
  { key: "check", label: "Restaurant Check" },
  { key: "prep", label: "Preparing" },
  { key: "driver", label: "Driver Assigned" },
  { key: "counter", label: "Paid at Counter" },
  { key: "out", label: "Out for Delivery" },
  { key: "done", label: "Delivered" },
];

function getStepState(status: string): { completed: number; active: number } {
  switch (status) {
    case "CREATED":
      return { completed: 0, active: 0 };
    case "PAID_ESCROW":
      return { completed: 1, active: 1 };
    case "CONFIRMED":
      return { completed: 2, active: 2 };
    case "DRIVER_ASSIGNED":
      return { completed: 3, active: 3 };
    case "DRIVER_AT_RESTAURANT":
    case "QR_SCANNED_PAID":
      return { completed: 4, active: 4 };
    case "OUT_FOR_DELIVERY":
      return { completed: 5, active: 5 };
    case "DELIVERED":
      return { completed: 7, active: -1 };
    default:
      return { completed: 0, active: -1 };
  }
}

function statusPillClass(status: string): string {
  if (
    status === "DELIVERED" ||
    status === "PAID_ESCROW" ||
    status === "CONFIRMED" ||
    status === "QR_SCANNED_PAID"
  ) {
    return "bg-[#00A859]/10 text-[#008F4C] border-[#00A859]/25";
  }
  if (status.startsWith("CANCELLED")) {
    return "bg-[#D32F2F]/10 text-[#D32F2F] border-[#D32F2F]/25";
  }
  if (status === "CREATED") {
    return "bg-[#F4F5F7] text-[#686B78] border-[#EAECEF]";
  }
  return "bg-[#1BA672]/10 text-[#0F8A65] border-[#1BA672]/25";
}

function ledgerPillClass(entryType: string): string {
  if (
    entryType === "CREDIT" ||
    entryType === "RELEASE" ||
    entryType === "DRIVER_EARNING"
  ) {
    return "bg-[#00A859]/10 text-[#008F4C] border-[#00A859]/25";
  }
  if (entryType === "HOLD" || entryType === "TRAVEL_COMP") {
    return "bg-[#F4F5F7] text-[#111827] border-[#EAECEF]";
  }
  return "bg-[#F4F5F7] text-[#686B78] border-[#EAECEF]";
}

export function CustomerWebApp({
  mockModeEnabled,
  paymentMode = "mock",
  initialMe,
}: {
  mockModeEnabled: boolean;
  paymentMode?: "mock" | "sandbox" | "live";
  initialMe?: MeState | null;
}) {
  const [tab, setTab] = useState<"explore" | "orders" | "wallet">("explore");
  const [me, setMe] = useState<MeState | null>(initialMe ?? null);
  const [authLoaded, setAuthLoaded] = useState(initialMe !== undefined);

  const [detectedLocation, setDetectedLocation] =
    useState<CustomerLocation | null>(null);
  const [addressDraft, setAddressDraft] = useState<StructuredAddressDraft>({
    house_flat_no: "",
    building_street: "",
    landmark: "",
    area_locality: "",
    city: "",
    pincode: "",
    lat: null,
    lng: null,
    accuracy_m: null,
    location_source: "MAP_PIN",
    pin_mismatch_confirmed: false,
  });
  const [addressVerification, setAddressVerification] =
    useState<AddressVerificationState>({
      status: "IDLE",
      message: null,
      distanceMeters: null,
      fieldErrors: {},
    });
  const [locationSheetOpen, setLocationSheetOpen] = useState(false);
  const [locationSearchAutoFocus, setLocationSearchAutoFocus] = useState(false);
  const [savedAddresses, setSavedAddresses] = useState<SavedLabeledAddress[]>([]);
  const [detectingGps, setDetectingGps] = useState(false);
  const [gpsError, setGpsError] = useState<string | null>(null);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [editProfileOpen, setEditProfileOpen] = useState(false);
  const [phoneVerifyOpen, setPhoneVerifyOpen] = useState(false);
  const [phoneVerifyReason, setPhoneVerifyReason] = useState<
    "checkout" | "profile"
  >("checkout");
  const [phoneVerifiedBanner, setPhoneVerifiedBanner] = useState<string | null>(
    null
  );

  const [restaurants, setRestaurants] = useState<RestaurantCardData[]>([]);
  const [restLoading, setRestLoading] = useState(true);
  const [restError, setRestError] = useState<string | null>(null);
  const [restSearch, setRestSearch] = useState("");
  const [selectedCraving, setSelectedCraving] = useState<string | null>(null);
  const [activeFilters, setActiveFilters] = useState<Set<FilterKey>>(
    () => new Set()
  );
  const [sortMode, setSortMode] = useState<SortMode>("nearest");

  const [selectedRest, setSelectedRest] = useState<RestaurantCardData | null>(
    null
  );
  const [menuItems, setMenuItems] = useState<MenuDishItem[]>([]);
  const [menuLoading, setMenuLoading] = useState(false);
  const [menuError, setMenuError] = useState<string | null>(null);

  const [cartRest, setCartRest] = useState<{ id: string; name: string } | null>(
    null
  );
  const [cartItems, setCartItems] = useState<CartEntry[]>([]);
  const [pendingCartReplace, setPendingCartReplace] = useState<{
    rest: RestaurantCardData;
    item: MenuDishItem;
  } | null>(null);
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [useWallet, setUseWallet] = useState(true);
  const [tipPaise, setTipPaise] = useState(0);
  const [customTipOpen, setCustomTipOpen] = useState(false);
  const [customTipRupees, setCustomTipRupees] = useState("");
  const [quote, setQuote] = useState<ServerQuote | null>(null);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [paymentError, setPaymentError] = useState<string | null>(null);
  const [payuRetrying, setPayuRetrying] = useState(false);
  const [pendingPayuBoltRetry, setPendingPayuBoltRetry] = useState<{
    boltPayload: PayuBoltPayload;
    orderId: string;
    paymentUrl: string | null;
    attemptSig: string;
  } | null>(null);
  const [placingOrder, setPlacingOrder] = useState(false);
  const [checkoutNotice, setCheckoutNotice] = useState<string | null>(null);
  const [payuVerifying, setPayuVerifying] = useState(false);
  const [payuFallbackUrl, setPayuFallbackUrl] = useState<string | null>(null);

  const [mockPayModal, setMockPayModal] = useState<{
    orderId: string;
    orderCode: string;
    upiPayablePaise: number;
  } | null>(null);
  const [mockPayBusy, setMockPayBusy] = useState(false);

  const [orders, setOrders] = useState<OrderSummary[]>([]);
  const [ordersLoading, setOrdersLoading] = useState(false);
  const [ordersHasMore, setOrdersHasMore] = useState(false);
  const [ordersNextOffset, setOrdersNextOffset] = useState<number | null>(null);
  const [loadingMoreOrders, setLoadingMoreOrders] = useState(false);
  const [orderFilter, setOrderFilter] = useState<
    "all" | "active" | "delivered" | "cancelled"
  >("all");
  const [reorderingOrderId, setReorderingOrderId] = useState<string | null>(
    null
  );
  const [reorderNotice, setReorderNotice] = useState<string | null>(null);
  const [quoteRetryNonce, setQuoteRetryNonce] = useState(0);
  const [trackingOrderId, setTrackingOrderId] = useState<string | null>(null);
  const [trackingDetail, setTrackingDetail] =
    useState<OrderDetailPayload | null>(null);
  const [trackingLoading, setTrackingLoading] = useState(false);
  const [trackingError, setTrackingError] = useState<string | null>(null);
  const [bannerDriverLocation, setBannerDriverLocation] =
    useState<OrderDetailPayload["driver_location"]>(null);
  const [arrivalHighlightOrderId, setArrivalHighlightOrderId] = useState<
    string | null
  >(null);
  const [notifPermission, setNotifPermission] = useState<
    NotificationPermission | "unsupported"
  >("unsupported");
  const [cancelConfirmOpen, setCancelConfirmOpen] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [invoiceOpen, setInvoiceOpen] = useState(false);

  const [helpOpen, setHelpOpen] = useState(false);
  const [helpOrderCtx, setHelpOrderCtx] = useState<{
    id: string;
    code: string;
    driverPhone?: string | null;
    refundTickets?: RefundTicketSummary[];
  } | null>(null);

  useEffect(() => {
    const onOpenHelp = (ev: Event) => {
      ev.preventDefault();
      setHelpOrderCtx(null);
      setHelpOpen(true);
    };
    window.addEventListener("fd:open-help", onOpenHelp);
    return () => window.removeEventListener("fd:open-help", onOpenHelp);
  }, []);
  const [packedPhotoOpen, setPackedPhotoOpen] = useState(false);
  const [issueModalOpen, setIssueModalOpen] = useState(false);
  const [issueAction, setIssueAction] = useState<"PARTIAL_REFUND" | "FULL_REJECT">("PARTIAL_REFUND");
  const [issueSelectedIds, setIssueSelectedIds] = useState<string[]>([]);
  const [issueNotes, setIssueNotes] = useState("");
  const [gateDropModalOpen, setGateDropModalOpen] = useState(false);
  const [handoverBusy, setHandoverBusy] = useState(false);
  const [handoverError, setHandoverError] = useState<string | null>(null);
  const [orderingHours, setOrderingHours] = useState<{
    ordering_open: boolean;
    reason: string | null;
    last_checkout_time?: string;
    support_close_time?: string;
  } | null>(null);

  const [walletData, setWalletData] = useState<WalletPayload | null>(null);
  const [walletLoading, setWalletLoading] = useState(false);
  const [toppingUp, setToppingUp] = useState(false);
  const [walletMsg, setWalletMsg] = useState<string | null>(null);
  const [walletError, setWalletError] = useState<string | null>(null);
  const [customTopupRupees, setCustomTopupRupees] = useState("");

  const placingRef = useRef(false);
  const mockTopUpRef = useRef(false);
  const gatewayTopUpRef = useRef(false);
  const cartHydratedRef = useRef(false);
  const hasFreshGpsFixRef = useRef(false);
  const suppressNextReverseRef = useRef(false);
  const checkoutPersistTimerRef = useRef<number | null>(null);
  const checkoutIdempRef = useRef<{ sig: string; key: string } | null>(null);
  const ordersInFlightRef = useRef(false);
  const trackingInFlightRef = useRef(false);
  const trackingAbortRef = useRef<AbortController | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const prevArrivedByOrderRef = useRef<Map<string, string | null>>(new Map());
  const arrivedAlertedRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    let active = true;
    void fetchOrderingHoursClient().then((json) => {
      if (active && json) {
        setOrderingHours(json);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const handleConfirmAllItems = async (orderId: string) => {
    setHandoverBusy(true);
    setHandoverError(null);
    try {
      const res = await fetch(`/api/orders/${orderId}/confirm-items`, {
        method: "POST",
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Could not unlock OTP.");
      await loadOrderDetail(orderId);
      void loadOrders();
    } catch (err) {
      setHandoverError(err instanceof Error ? err.message : "Failed to unlock OTP.");
    } finally {
      setHandoverBusy(false);
    }
  };

  const handleReportDoorstepIssue = async (orderId: string) => {
    setHandoverBusy(true);
    setHandoverError(null);
    try {
      const res = await fetch(`/api/orders/${orderId}/doorstep-issue`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: issueAction,
          affected_item_ids:
            issueAction === "FULL_REJECT" ? [] : issueSelectedIds,
          ...(issueNotes.trim() ? { notes: issueNotes.trim() } : {}),
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Could not report issue.");
      setIssueModalOpen(false);
      setIssueNotes("");
      await loadOrderDetail(orderId);
    } catch (err) {
      setHandoverError(err instanceof Error ? err.message : "Failed to report issue.");
    } finally {
      setHandoverBusy(false);
    }
  };

  const handleConfirmGateDrop = async (orderId: string) => {
    setHandoverBusy(true);
    setHandoverError(null);
    try {
      const res = await fetch(`/api/orders/${orderId}/waive-gate-drop`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accepted_waiver: true }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Could not waive gate drop.");
      setGateDropModalOpen(false);
      await loadOrderDetail(orderId);
    } catch (err) {
      setHandoverError(err instanceof Error ? err.message : "Failed to confirm gate drop.");
    } finally {
      setHandoverBusy(false);
    }
  };

  const loadMe = useCallback(async () => {
    try {
      const res = await fetch("/api/me", {
        cache: "no-store",
        credentials: "same-origin",
      });
      if (res.ok) {
        setMe((await res.json()) as MeState);
      } else if (res.status === 401 || res.status === 403) {
        setMe(null);
      }
    } catch {
      // Preserve current session state on transient network errors
    } finally {
      setAuthLoaded(true);
    }
  }, []);

  const [serviceZone, setServiceZone] = useState({
    centerLat: PILOT_CENTER_LAT,
    centerLng: PILOT_CENTER_LNG,
    maxRadiusMeters: PILOT_RADIUS_METERS,
  });

  const loadRestaurants = useCallback(async (lat: number, lng: number) => {
    setRestLoading(true);
    setRestError(null);
    try {
      const res = await fetch(`/api/restaurants?lat=${lat}&lng=${lng}`, {
        cache: "no-store",
      });
      const json = await res.json();
      if (!res.ok)
        throw new Error(json.error ?? "Failed to load restaurants.");
      setRestaurants((json.restaurants ?? []) as RestaurantCardData[]);
      if (
        json.pilot_center &&
        typeof json.pilot_center.lat === "number" &&
        typeof json.pilot_center.lng === "number" &&
        typeof json.pilot_center.radius_km === "number" &&
        json.pilot_center.radius_km > 0
      ) {
        setServiceZone({
          centerLat: json.pilot_center.lat,
          centerLng: json.pilot_center.lng,
          maxRadiusMeters: Math.round(json.pilot_center.radius_km * 1000),
        });
      }
    } catch (err) {
      setRestError(
        err instanceof Error ? err.message : "Failed to load restaurants."
      );
    } finally {
      setRestLoading(false);
    }
  }, []);

  const triggerArrivalAlert = useCallback(
    (orderId: string, orderCode: string) => {
      if (arrivedAlertedRef.current.has(orderId)) return;
      arrivedAlertedRef.current.add(orderId);
      setArrivalHighlightOrderId(orderId);

      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext })
            .webkitAudioContext;
        if (AudioCtx && !audioCtxRef.current) {
          audioCtxRef.current = new AudioCtx();
        }
        playChimeBeep(audioCtxRef.current);
      } catch {
        // Ignore browser autoplay restrictions
      }

      sendBrowserNotification(
        `Rider has arrived! (${orderCode})`,
        "Your rider has arrived at your doorstep! Open Food Direct to inspect your order and unlock your Delivery OTP."
      );

      window.setTimeout(() => {
        setArrivalHighlightOrderId((curr) => (curr === orderId ? null : curr));
      }, 10_000);
    },
    []
  );

  const observeArrivalTransition = useCallback(
    (
      orderId: string,
      orderCode: string,
      nextArrivedAt: string | null | undefined
    ) => {
      const normalized = nextArrivedAt ?? null;
      const hadPrev = prevArrivedByOrderRef.current.has(orderId);
      const prev = prevArrivedByOrderRef.current.get(orderId) ?? null;
      prevArrivedByOrderRef.current.set(orderId, normalized);
      if (hadPrev && !prev && normalized) {
        triggerArrivalAlert(orderId, orderCode);
      }
    },
    [triggerArrivalAlert]
  );

  const handleEnableArrivalAlerts = useCallback(async () => {
    const permission = await requestBrowserNotificationPermission();
    setNotifPermission(permission);
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (AudioCtx && !audioCtxRef.current) {
        audioCtxRef.current = new AudioCtx();
      }
      playChimeBeep(audioCtxRef.current);
    } catch {
      // Ignore
    }
  }, []);

  useEffect(() => {
    if (typeof window !== "undefined" && "Notification" in window) {
      setNotifPermission(Notification.permission);
    }
  }, []);

  const loadOrders = useCallback(
    async (opts?: { append?: boolean; offset?: number }) => {
      if (!me) return;
      const append = Boolean(opts?.append);
      if (!append && ordersInFlightRef.current) return;
      if (!append) ordersInFlightRef.current = true;
      const offset = opts?.offset ?? 0;
      if (append) setLoadingMoreOrders(true);
      else setOrdersLoading(true);
      try {
        const res = await fetch(`/api/orders?limit=20&offset=${offset}`, {
          cache: "no-store",
        });
        if (res.ok) {
          const json = (await res.json()) as {
            orders?: OrderSummary[];
            has_more?: boolean;
            next_offset?: number | null;
          };
          const nextOrders = json.orders ?? [];
          for (const o of nextOrders) {
            observeArrivalTransition(
              o.id,
              o.order_code,
              o.driver_arrived_at
            );
          }
          setOrders((prev) => {
            if (!append) return nextOrders;
            const seen = new Set(prev.map((p) => p.id));
            return [...prev, ...nextOrders.filter((o) => !seen.has(o.id))];
          });
          setOrdersHasMore(Boolean(json.has_more));
          setOrdersNextOffset(
            typeof json.next_offset === "number" ? json.next_offset : null
          );
        }
      } finally {
        if (append) setLoadingMoreOrders(false);
        else {
          ordersInFlightRef.current = false;
          setOrdersLoading(false);
        }
      }
    },
    [me, observeArrivalTransition]
  );

  const loadWallet = useCallback(async () => {
    if (!me) return;
    setWalletLoading(true);
    try {
      const res = await fetch("/api/wallet", { cache: "no-store" });
      if (res.ok) {
        setWalletData((await res.json()) as WalletPayload);
      }
    } finally {
      setWalletLoading(false);
    }
  }, [me]);

  const loadOrderDetail = useCallback(
    async (orderId: string, silent = false) => {
      if (silent && trackingInFlightRef.current) return;
      if (!silent && trackingAbortRef.current) {
        trackingAbortRef.current.abort();
      }
      const controller = new AbortController();
      trackingAbortRef.current = controller;
      trackingInFlightRef.current = true;
      if (!silent) {
        setTrackingLoading(true);
        setTrackingError(null);
      }
      try {
        const res = await fetch(`/api/orders/${orderId}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!res.ok) {
          const errJson = (await res.json().catch(() => ({}))) as {
            error?: string;
          };
          if (!silent) {
            setTrackingError(
              errJson.error ?? "Could not load live order details."
            );
          }
          return;
        }
        const detail = (await res.json()) as OrderDetailPayload;
        observeArrivalTransition(
          detail.order.id,
          detail.order.order_code,
          detail.order.driver_arrived_at
        );
        setTrackingError(null);
        setTrackingDetail(detail);
        setBannerDriverLocation(detail.driver_location ?? null);
        setOrders((prev) =>
          prev.map((o) =>
            o.id === detail.order.id
              ? {
                  ...o,
                  status: detail.order.status,
                  driver_id: detail.order.driver_id,
                  driver_arrived_at: detail.order.driver_arrived_at ?? null,
                  driver_name: detail.order.driver_name ?? null,
                  driver_phone: detail.order.driver_phone ?? null,
                  delivery_otp: detail.order.delivery_otp ?? o.delivery_otp,
                }
              : o
          )
        );
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          return;
        }
        if (!silent) {
          setTrackingError(
            "Network error while loading live order status. Please try again."
          );
        }
      } finally {
        if (trackingAbortRef.current === controller) {
          trackingAbortRef.current = null;
          trackingInFlightRef.current = false;
        }
        if (!silent) setTrackingLoading(false);
      }
    },
    [observeArrivalTransition]
  );

  useEffect(() => {
    void loadMe();

    if (
      !process.env.NEXT_PUBLIC_SUPABASE_URL ||
      !process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
    ) {
      return;
    }

    try {
      const supabase = createSupabaseBrowserClient();
      const {
        data: { subscription },
      } = supabase.auth.onAuthStateChange((event) => {
        if (
          event === "SIGNED_IN" ||
          event === "TOKEN_REFRESHED" ||
          event === "USER_UPDATED"
        ) {
          void loadMe();
        }
      });
      return () => {
        subscription.unsubscribe();
      };
    } catch {
      return;
    }
  }, [loadMe]);

  // Auto-open Reverse WhatsApp Verification modal once after Google Sign-In
  useEffect(() => {
    if (!me || me.user.phone_verified !== false) {
      return;
    }
    const url = new URL(window.location.href);
    const hasFlag = url.searchParams.get("verify_phone") === "1";
    const storageKey = `fd_wa_prompted_${me.user.id}`;
    const alreadyPrompted = (() => {
      try {
        return window.sessionStorage.getItem(storageKey) === "1";
      } catch {
        return false;
      }
    })();

    if (hasFlag || !alreadyPrompted) {
      setPhoneVerifyReason("profile");
      setPhoneVerifyOpen(true);
      try {
        window.sessionStorage.setItem(storageKey, "1");
      } catch {
        // Ignore storage errors
      }
      if (hasFlag) {
        url.searchParams.delete("verify_phone");
        const cleaned = `${url.pathname}${url.search}${url.hash}`;
        window.history.replaceState({}, "", cleaned);
      }
    }
  }, [me]);

  // Hydrate persisted cart once after mount (SSR-safe)
  useEffect(() => {
    const savedCart = loadSavedCart();
    if (savedCart) {
      setCartRest(savedCart.rest);
      setCartItems(savedCart.items);
    }
    cartHydratedRef.current = true;
  }, []);

  // Hydrate user-scoped location & saved labeled addresses (never overwrite a fresh GPS fix)
  useEffect(() => {
    if (!authLoaded) return;
    const uid = me?.user.id ?? null;
    setSavedAddresses(loadSavedLabeledAddresses(uid));
    if (hasFreshGpsFixRef.current) return;

    const saved = loadSavedCustomerLocation(uid);
    if (saved) {
      setDetectedLocation(saved);
      setAddressDraft({
        house_flat_no: saved.house_flat_no ?? "",
        building_street: saved.building_street ?? "",
        landmark: saved.landmark ?? "",
        area_locality: saved.area_locality ?? "",
        city: saved.city ?? "",
        pincode: saved.pincode ?? "",
        lat: saved.lat,
        lng: saved.lng,
        accuracy_m: saved.accuracy_m ?? null,
        location_source: saved.location_source ?? "MAP_PIN",
        pin_mismatch_confirmed: false,
      });
    }
  }, [authLoaded, me?.user.id]);

  useEffect(() => {
    return () => {
      if (checkoutPersistTimerRef.current !== null) {
        window.clearTimeout(checkoutPersistTimerRef.current);
      }
    };
  }, []);

  // Persist cart changes to localStorage so browsing logged out survives /login redirect
  useEffect(() => {
    if (!cartHydratedRef.current) return;
    if (cartRest && cartItems.length > 0) {
      saveCartToStorage(cartRest, cartItems);
    } else {
      clearSavedCart();
    }
  }, [cartRest, cartItems]);

  // Verify payment gateway redirect return params (`wallet_topup_id` or `payment_order_id`)
  useEffect(() => {
    if (!me) return;
    const params = new URLSearchParams(window.location.search);
    const topupId = params.get("wallet_topup_id");
    const paymentOrderId = params.get("payment_order_id");
    if (!topupId && !paymentOrderId) return;

    void (async () => {
      if (topupId) {
        setTab("wallet");
        setWalletMsg("Verifying payment status...");
        try {
          const res = await fetch("/api/wallet/topup/verify", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ topup_order_id: topupId }),
          });
          const json = await res.json();
          if (res.ok && json.credited) {
            setWalletMsg(
              `Added ${formatINR(json.amount_paise as number)} to your Food Direct Refund Credits.`
            );
          } else if (res.ok && json.status === "FAILED") {
            setWalletMsg(
              "Payment was cancelled or failed. No amount was added."
            );
          } else {
            setWalletMsg(
              json.error ??
                "Verification is pending confirmation from the payment gateway. Refresh in a moment."
            );
          }
          await Promise.all([loadMe(), loadWallet()]);
        } catch {
          setWalletMsg("Could not verify status right now. Please refresh.");
        }
      } else if (paymentOrderId) {
        try {
          const res = await fetch(
            `/api/orders/${encodeURIComponent(paymentOrderId)}/verify-payment`,
            {
              method: "POST",
            }
          );
          const json = (await res.json().catch(() => ({}))) as {
            paid?: boolean;
            status?: string;
          };

          if (res.ok && json.paid) {
            setCartItems([]);
            setCartRest(null);
            clearSavedCart();
            checkoutIdempRef.current = null;
            setSelectedRest(null);
            setTab("orders");
            await Promise.all([loadMe(), loadOrders(), loadWallet()]);
            setTrackingOrderId(paymentOrderId);
            await loadOrderDetail(paymentOrderId);
          } else {
            // Release any held refund credits on an abandoned CREATED order
            if (res.ok && json.status === "CREATED") {
              await fetch(
                `/api/orders/${encodeURIComponent(paymentOrderId)}/cancel`,
                { method: "POST" }
              ).catch(() => undefined);
            }
            await Promise.all([loadMe(), loadOrders(), loadWallet()]);
            const hasCart = Boolean(loadSavedCart());
            if (hasCart) {
              openCheckout();
              setPaymentError(
                "Payment was not completed. Your cart is still saved — please try again."
              );
            } else {
              setTab("orders");
              setTrackingOrderId(paymentOrderId);
              await loadOrderDetail(paymentOrderId);
            }
          }
        } catch {
          setTab("orders");
          await Promise.all([loadMe(), loadOrders(), loadWallet()]);
        }
      }

      const cleanUrl = new URL(window.location.href);
      cleanUrl.searchParams.delete("wallet_topup_id");
      cleanUrl.searchParams.delete("payment_order_id");
      window.history.replaceState({}, "", cleanUrl.pathname + cleanUrl.search);
    })();
  }, [me, loadMe, loadWallet, loadOrders, loadOrderDetail]);

  const isOutsidePilotZone = useCallback(
    (lat: number, lng: number) => {
      return (
        haversineDistanceMeters(
          lat,
          lng,
          serviceZone.centerLat,
          serviceZone.centerLng
        ) > serviceZone.maxRadiusMeters
      );
    },
    [serviceZone.centerLat, serviceZone.centerLng, serviceZone.maxRadiusMeters]
  );

  const activeBrowseLat =
    detectedLocation &&
    !isOutsidePilotZone(detectedLocation.lat, detectedLocation.lng)
      ? detectedLocation.lat
      : serviceZone.centerLat;
  const activeBrowseLng =
    detectedLocation &&
    !isOutsidePilotZone(detectedLocation.lat, detectedLocation.lng)
      ? detectedLocation.lng
      : serviceZone.centerLng;

  const activeDeliveryLat =
    addressDraft.lat ?? detectedLocation?.lat ?? null;
  const activeDeliveryLng =
    addressDraft.lng ?? detectedLocation?.lng ?? null;

  const addressValidationResult = useMemo(
    () =>
      validateStructuredDeliveryAddress({
        house_flat_no: addressDraft.house_flat_no,
        building_street: addressDraft.building_street,
        landmark: addressDraft.landmark,
        area_locality: addressDraft.area_locality,
        city: addressDraft.city,
        pincode: addressDraft.pincode,
        delivery_lat: activeDeliveryLat ?? 0,
        delivery_lng: activeDeliveryLng ?? 0,
        delivery_accuracy_m: addressDraft.accuracy_m,
        location_source: addressDraft.location_source,
        pin_mismatch_confirmed: addressDraft.pin_mismatch_confirmed,
      }),
    [addressDraft, activeDeliveryLat, activeDeliveryLng]
  );

  const isCheckoutAddressBlocked =
    !addressValidationResult.valid ||
    activeDeliveryLat === null ||
    activeDeliveryLng === null ||
    isNullIsland(activeDeliveryLat, activeDeliveryLng);

  useEffect(() => {
    void loadRestaurants(activeBrowseLat, activeBrowseLng);
  }, [activeBrowseLat, activeBrowseLng, loadRestaurants]);

  useEffect(() => {
    if (me) void loadOrders();
  }, [me, loadOrders]);

  useEffect(() => {
    if (me && tab === "orders") void loadOrders();
    if (me && tab === "wallet") void loadWallet();
  }, [me, tab, loadOrders, loadWallet]);

  // Preload PayU Checkout Plus (Bolt) SDK and refresh wallet credits when checkout opens
  useEffect(() => {
    if (!checkoutOpen) return;
    void preloadPayuBoltSdk("https://jssdk.payu.in/bolt/bolt.min.js");
    void loadMe();
  }, [checkoutOpen, loadMe]);

  // Global Escape key handler for inline modals (closes top-most open modal safely)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (helpOpen || editProfileOpen || phoneVerifyOpen) return;
      if (gateDropModalOpen) {
        if (!handoverBusy) {
          setGateDropModalOpen(false);
          setHandoverError(null);
        }
        return;
      }
      if (issueModalOpen) {
        if (!handoverBusy) {
          setIssueModalOpen(false);
          setHandoverError(null);
        }
        return;
      }
      if (packedPhotoOpen) {
        setPackedPhotoOpen(false);
        return;
      }
      if (invoiceOpen) {
        setInvoiceOpen(false);
        return;
      }
      if (pendingCartReplace) {
        setPendingCartReplace(null);
        return;
      }
      if (trackingOrderId) {
        if (!cancelling) {
          setTrackingOrderId(null);
          setTrackingDetail(null);
          setTrackingError(null);
          setCancelConfirmOpen(false);
          setCancelError(null);
          setInvoiceOpen(false);
        }
        return;
      }
      if (checkoutOpen && !placingOrder) {
        setCheckoutOpen(false);
        return;
      }
      if (locationSheetOpen) {
        setLocationSheetOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    helpOpen,
    editProfileOpen,
    phoneVerifyOpen,
    gateDropModalOpen,
    issueModalOpen,
    handoverBusy,
    packedPhotoOpen,
    invoiceOpen,
    pendingCartReplace,
    trackingOrderId,
    cancelling,
    checkoutOpen,
    placingOrder,
    locationSheetOpen,
  ]);

  const activeBannerOrder = useMemo(() => {
    return (
      orders.find((o) => ACTIVE_BANNER_STATUSES.has(o.status as OrderStatus)) ??
      null
    );
  }, [orders]);

  // Live tracking for both the open modal and the persistent sticky top banner
  const liveOrderId = trackingOrderId ?? activeBannerOrder?.id ?? null;
  const trackingStatus = trackingDetail?.order.status ?? null;
  const liveOrderIsTerminal = trackingOrderId
    ? trackingStatus
      ? TERMINAL_STATUSES.has(trackingStatus)
      : false
    : false;
  useEffect(() => {
    if (!liveOrderId || liveOrderIsTerminal || !me) {
      return;
    }

    let cancelled = false;
    let pollInFlight = false;
    let pollAbort: AbortController | null = null;

    const applyDriverArrived = (arrivedAt: string) => {
      const matchingSummary = orders.find((o) => o.id === liveOrderId);
      const orderCode =
        trackingDetail?.order.id === liveOrderId
          ? trackingDetail.order.order_code
          : matchingSummary?.order_code ?? "Order";

      observeArrivalTransition(liveOrderId, orderCode, arrivedAt);
      triggerArrivalAlert(liveOrderId, orderCode);

      setOrders((prev) =>
        prev.map((o) =>
          o.id === liveOrderId ? { ...o, driver_arrived_at: arrivedAt } : o
        )
      );
      setTrackingDetail((prev) =>
        prev && prev.order.id === liveOrderId
          ? {
              ...prev,
              order: {
                ...prev.order,
                driver_arrived_at: prev.order.driver_arrived_at ?? arrivedAt,
              },
            }
          : prev
      );
    };

    const pollLocation = async () => {
      if (cancelled || pollInFlight) return;
      if (typeof document !== "undefined" && document.hidden) return;
      pollInFlight = true;
      const controller = new AbortController();
      pollAbort = controller;
      try {
        const res = await fetch(
          `/api/orders/${encodeURIComponent(liveOrderId)}/location`,
          { cache: "no-store", signal: controller.signal }
        );
        if (!res.ok || cancelled) return;
        const json = (await res.json()) as {
          status: string;
          driver_id: string | null;
          driver_arrived_at?: string | null;
          pickup_bill_photo_url?: string | null;
          handover_photo_url?: string | null;
          dispute_open_bag_photo_url?: string | null;
          handover_mode?: string | null;
          otp_unlocked_at?: string | null;
          driver_location: OrderDetailPayload["driver_location"];
        };
        if (cancelled) return;

        setBannerDriverLocation(json.driver_location ?? null);

        const nextArrivedAt = json.driver_arrived_at ?? null;
        if (nextArrivedAt) {
          const summary = orders.find((o) => o.id === liveOrderId);
          observeArrivalTransition(
            liveOrderId,
            trackingDetail?.order.id === liveOrderId
              ? trackingDetail.order.order_code
              : summary?.order_code ?? "Order",
            nextArrivedAt
          );
        }

        let needsFullReload = false;
        setOrders((prev) =>
          prev.map((o) => {
            if (o.id !== liveOrderId) return o;
            if (
              o.status !== json.status ||
              (o.driver_id ?? null) !== (json.driver_id ?? null) ||
              (o.pickup_bill_photo_url ?? null) !==
                (json.pickup_bill_photo_url ?? null) ||
              (o.handover_photo_url ?? null) !==
                (json.handover_photo_url ?? null) ||
              (o.handover_mode ?? null) !== (json.handover_mode ?? null) ||
              (o.otp_unlocked_at ?? null) !== (json.otp_unlocked_at ?? null)
            ) {
              needsFullReload = true;
            }
            return {
              ...o,
              status: json.status,
              driver_id: json.driver_id,
              driver_arrived_at: nextArrivedAt ?? o.driver_arrived_at ?? null,
              pickup_bill_photo_url:
                json.pickup_bill_photo_url ?? o.pickup_bill_photo_url ?? null,
              handover_photo_url:
                json.handover_photo_url ?? o.handover_photo_url ?? null,
              handover_mode: json.handover_mode ?? o.handover_mode ?? null,
              otp_unlocked_at:
                json.otp_unlocked_at ?? o.otp_unlocked_at ?? null,
            };
          })
        );

        setTrackingDetail((prev) => {
          if (!prev || prev.order.id !== liveOrderId) return prev;
          if (
            prev.order.status !== json.status ||
            (prev.order.driver_id ?? null) !== (json.driver_id ?? null) ||
            (prev.order.pickup_bill_photo_url ?? null) !==
              (json.pickup_bill_photo_url ?? null) ||
            (prev.order.handover_photo_url ?? null) !==
              (json.handover_photo_url ?? null) ||
            (prev.order.dispute_open_bag_photo_url ?? null) !==
              (json.dispute_open_bag_photo_url ?? null) ||
            (prev.order.handover_mode ?? null) !==
              (json.handover_mode ?? null) ||
            (prev.order.otp_unlocked_at ?? null) !==
              (json.otp_unlocked_at ?? null)
          ) {
            needsFullReload = true;
            return prev;
          }
          return {
            ...prev,
            order: {
              ...prev.order,
              driver_arrived_at:
                nextArrivedAt ?? prev.order.driver_arrived_at ?? null,
            },
            driver_location: json.driver_location ?? null,
          };
        });

        if (needsFullReload) {
          void loadOrders();
          if (trackingOrderId === liveOrderId) {
            void loadOrderDetail(liveOrderId, true);
          }
        }
      } catch {
        // Quiet retry on next poll
      } finally {
        pollInFlight = false;
      }
    };

    void pollLocation();
    const pollId = setInterval(() => {
      void pollLocation();
    }, 12_000);
    const onVisibilityChange = () => {
      if (typeof document !== "undefined" && !document.hidden) {
        void pollLocation();
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }

    let cleanupRealtime: (() => void) | undefined;
    if (
      process.env.NEXT_PUBLIC_SUPABASE_URL &&
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
    ) {
      try {
        const supabase = createSupabaseBrowserClient();
        const orderChannel = supabase
          .channel(`customer-order-${liveOrderId}`)
          .on(
            "postgres_changes",
            {
              event: "UPDATE",
              schema: "public",
              table: "orders",
              filter: `id=eq.${liveOrderId}`,
            },
            () => {
              void loadOrders();
              if (trackingOrderId === liveOrderId) {
                void loadOrderDetail(liveOrderId, true);
              }
            }
          )
          .subscribe();

        let gpsChannel: ReturnType<typeof supabase.channel> | null = null;
        void (async () => {
          try {
            const { data } = await supabase.auth.getSession();
            if (cancelled) return;
            if (data.session?.access_token) {
              await supabase.realtime.setAuth(data.session.access_token);
            }
            if (cancelled) return;
            gpsChannel = supabase
              .channel(`order-gps:${liveOrderId}`, {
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
                  const nextLoc = {
                    lat: p.lat,
                    lng: p.lng,
                    heading: typeof p.heading === "number" ? p.heading : null,
                    updated_at:
                      typeof p.updated_at === "string"
                        ? p.updated_at
                        : new Date().toISOString(),
                    is_stale: false,
                  };
                  setBannerDriverLocation(nextLoc);
                  const broadcastStatus =
                    typeof p.status === "string" ? p.status : null;
                  let statusChanged = false;
                  setTrackingDetail((prev) => {
                    if (!prev || prev.order.id !== liveOrderId) return prev;
                    if (
                      broadcastStatus &&
                      prev.order.status !== broadcastStatus
                    ) {
                      statusChanged = true;
                    }
                    return {
                      ...prev,
                      driver_location: nextLoc,
                    };
                  });
                  if (statusChanged) {
                    void loadOrders();
                    if (trackingOrderId === liveOrderId) {
                      void loadOrderDetail(liveOrderId, true);
                    }
                  }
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
                  applyDriverArrived(arrivedAt);
                }
              )
              .on(
                "broadcast",
                { event: "pickup_photo_uploaded" },
                () => {
                  void loadOrders();
                  void loadOrderDetail(liveOrderId, true);
                }
              )
              .on(
                "broadcast",
                { event: "handover_photo_uploaded" },
                () => {
                  setTrackingOrderId(liveOrderId);
                  void loadOrders();
                  void loadOrderDetail(liveOrderId, true);
                }
              )
              .on(
                "broadcast",
                { event: "dispute_photo_uploaded" },
                () => {
                  void loadOrders();
                  void loadOrderDetail(liveOrderId, true);
                }
              )
              .on(
                "broadcast",
                { event: "admin_force_closed" },
                () => {
                  void loadOrders();
                  void loadOrderDetail(liveOrderId, true);
                }
              )
              .subscribe();
          } catch {
            // Lightweight fallback poll covers local dev bypass or offline auth
          }
        })();

        cleanupRealtime = () => {
          void supabase.removeChannel(orderChannel);
          if (gpsChannel) {
            void supabase.removeChannel(gpsChannel);
          }
        };
      } catch {
        // Lightweight fallback poll remains active
      }
    }

    return () => {
      cancelled = true;
      pollAbort?.abort();
      clearInterval(pollId);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
      if (cleanupRealtime) cleanupRealtime();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    liveOrderId,
    liveOrderIsTerminal,
    trackingOrderId,
    me?.user.id,
    me?.user.role,
    loadOrders,
    loadOrderDetail,
    observeArrivalTransition,
    triggerArrivalAlert,
  ]);

  // Fetch server-locked quote when checkout opens or cart/location changes
  useEffect(() => {
    if (
      !checkoutOpen ||
      !me ||
      !cartRest ||
      cartItems.length === 0
    ) {
      return;
    }

    if (activeDeliveryLat === null || activeDeliveryLng === null) {
      setQuote(null);
      setQuoteError(null);
      setQuoteLoading(false);
      return;
    }

    let cancelled = false;
    setQuoteLoading(true);
    setQuoteError(null);

    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const res = await fetch("/api/orders/quote", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              restaurant_id: cartRest.id,
              items: cartItems.map((i) => ({
                menu_item_id: i.menu_item_id,
                qty: i.qty,
              })),
              delivery_lat: activeDeliveryLat,
              delivery_lng: activeDeliveryLng,
              tip_paise: tipPaise,
            }),
          });
          const json = await res.json();
          if (cancelled) return;
          if (!res.ok) {
            if (
              json.code === "ITEM_UNAVAILABLE" ||
              json.code === "RESTAURANT_CLOSED"
            ) {
              setQuote(null);
              setQuoteError(
                json.error ??
                  "One or more items in your cart are unavailable right now. Menu refreshed."
              );
              void loadRestaurants(activeBrowseLat, activeBrowseLng);
              void (async () => {
                const menuRes = await fetch(`/api/restaurants/${cartRest.id}`, {
                  cache: "no-store",
                });
                if (menuRes.ok) {
                  const menuJson = await menuRes.json();
                  setMenuItems((menuJson.menu_items ?? []) as MenuDishItem[]);
                  if (menuJson.restaurant) {
                    setSelectedRest((prev) =>
                      prev && prev.id === cartRest.id
                        ? { ...prev, is_open: Boolean(menuJson.restaurant.is_open) }
                        : prev
                    );
                  }
                }
              })();
              return;
            }
            throw new Error(json.error ?? "Failed to compute server quote.");
          }
          setQuote(json.quote as ServerQuote);
        } catch (err) {
          if (!cancelled) {
            setQuote(null);
            setQuoteError(err instanceof Error ? err.message : "Quote failed.");
          }
        } finally {
          if (!cancelled) setQuoteLoading(false);
        }
      })();
    }, 250);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    checkoutOpen,
    me,
    cartRest,
    cartItems,
    activeDeliveryLat,
    activeDeliveryLng,
    activeBrowseLat,
    activeBrowseLng,
    loadRestaurants,
    quoteRetryNonce,
    tipPaise,
  ]);

  async function openRestaurant(rest: RestaurantCardData) {
    setSelectedRest(rest);
    setTab("explore");
    setMenuLoading(true);
    setMenuError(null);
    setMenuItems([]);
    window.scrollTo({ top: 0, behavior: "smooth" });
    try {
      const res = await fetch(`/api/restaurants/${rest.id}`, {
        cache: "no-store",
      });
      if (!res.ok) {
        const errJson = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        setMenuError(
          errJson.error ?? "Unable to load dishes right now. Please try again."
        );
        return;
      }
      const json = await res.json();
      setMenuItems((json.menu_items ?? []) as MenuDishItem[]);
    } catch {
      setMenuError("Network error while loading this menu. Please try again.");
    } finally {
      setMenuLoading(false);
    }
  }

  function addItemToCart(rest: RestaurantCardData, item: MenuDishItem) {
    const inclusivePricePaise =
      item.display_price_paise ?? item.dine_in_price_paise;

    if (cartRest && cartRest.id !== rest.id && cartItems.length > 0) {
      setPendingCartReplace({ rest, item });
      return;
    }

    setCartRest({ id: rest.id, name: rest.name });
    setCartItems((prev) => {
      const existing = prev.find((p) => p.menu_item_id === item.id);
      if (existing) {
        return prev.map((p) =>
          p.menu_item_id === item.id
            ? { ...p, qty: Math.min(50, p.qty + 1) }
            : p
        );
      }
      return [
        ...prev,
        {
          menu_item_id: item.id,
          name: item.name,
          dine_in_price_paise: inclusivePricePaise,
          is_veg: item.is_veg,
          qty: 1,
        },
      ];
    });
  }

  function confirmReplaceCart() {
    if (!pendingCartReplace) return;
    const { rest, item } = pendingCartReplace;
    const inclusivePricePaise =
      item.display_price_paise ?? item.dine_in_price_paise;
    checkoutIdempRef.current = null;
    setCartRest({ id: rest.id, name: rest.name });
    setCartItems([
      {
        menu_item_id: item.id,
        name: item.name,
        dine_in_price_paise: inclusivePricePaise,
        is_veg: item.is_veg,
        qty: 1,
      },
    ]);
    setPendingCartReplace(null);
  }

  function updateCartQty(menuItemId: string, delta: number) {
    setCartItems((prev) => {
      const next = prev
        .map((p) =>
          p.menu_item_id === menuItemId
            ? { ...p, qty: Math.min(50, p.qty + delta) }
            : p
        )
        .filter((p) => p.qty > 0);
      if (next.length === 0) {
        setCartRest(null);
        checkoutIdempRef.current = null;
      }
      return next;
    });
  }

  function toggleFilter(key: FilterKey) {
    setActiveFilters((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  const cartItemCount = useMemo(
    () => cartItems.reduce((sum, i) => sum + i.qty, 0),
    [cartItems]
  );
  const cartSubtotalPaise = useMemo(
    () => cartItems.reduce((sum, i) => sum + i.dine_in_price_paise * i.qty, 0),
    [cartItems]
  );

  const {
    availableWalletPaise,
    showCreditToggle,
    shouldUseWallet,
    walletAppliedPaise,
    remainingUpiPaise,
  } = computeCheckoutWalletState({
    cachedBalancePaise: me?.wallet.cached_balance_paise,
    grandTotalPaise: quote?.total_paise,
    useWallet,
  });

  const cartItemsSig = [...cartItems]
    .sort((a, b) => a.menu_item_id.localeCompare(b.menu_item_id))
    .map((i) => `${i.menu_item_id}:${i.qty}`)
    .join(",");
  const checkoutPaymentSigRef = useRef<string | null>(null);

  // Clear stale payment errors & Bolt retry state only when cart/location/credit choice changes
  useEffect(() => {
    const sig = `${cartRest?.id ?? ""}|${cartItemsSig}|${
      activeDeliveryLat?.toFixed(5) ?? ""
    },${activeDeliveryLng?.toFixed(5) ?? ""}|${shouldUseWallet ? "1" : "0"}`;
    if (
      checkoutPaymentSigRef.current !== null &&
      checkoutPaymentSigRef.current !== sig
    ) {
      setPaymentError(null);
      setPayuFallbackUrl(null);
      setPendingPayuBoltRetry(null);
    }
    checkoutPaymentSigRef.current = sig;
  }, [
    cartRest?.id,
    cartItemsSig,
    activeDeliveryLat,
    activeDeliveryLng,
    shouldUseWallet,
  ]);

  async function refreshActiveRestaurantAndFeed(restaurantId: string) {
    void loadRestaurants(activeBrowseLat, activeBrowseLng);
    try {
      const res = await fetch(`/api/restaurants/${restaurantId}`, {
        cache: "no-store",
      });
      if (res.ok) {
        const json = await res.json();
        setMenuItems((json.menu_items ?? []) as MenuDishItem[]);
        if (json.restaurant) {
          setSelectedRest((prev) =>
            prev && prev.id === restaurantId
              ? { ...prev, is_open: Boolean(json.restaurant.is_open) }
              : prev
          );
        }
      }
    } catch {
      // Best-effort refresh
    }
  }

  async function runPayuBoltAttempt(args: {
    boltPayload: PayuBoltPayload;
    orderId: string;
    paymentUrl: string | null;
    attemptSig: string;
    forceReload?: boolean;
  }) {
    const { boltPayload, orderId, paymentUrl, attemptSig, forceReload } = args;
    if (forceReload) {
      await preloadPayuBoltSdk(boltPayload.sdkUrl, { forceReload: true });
    }
    const outcome = await openAndVerifyPayuBoltCheckout({
      boltPayload,
      orderId,
      onVerifying: () => setPayuVerifying(true),
    });
    setPayuVerifying(false);

    if (outcome.status === "verified") {
      setCartItems([]);
      setCartRest(null);
      clearSavedCart();
      checkoutIdempRef.current = null;
      setSelectedRest(null);
      setPayuFallbackUrl(null);
      setPendingPayuBoltRetry(null);
      setPaymentError(null);
      setTipPaise(0);
      setCustomTipOpen(false);
      setCustomTipRupees("");
      setTab("orders");
      await Promise.all([loadMe(), loadOrders(), loadWallet()]);
      setTrackingOrderId(orderId);
      await loadOrderDetail(orderId);
      return;
    }

    if (outcome.status === "cancelled" || outcome.status === "failed") {
      const cancelRes = await fetch(
        `/api/orders/${encodeURIComponent(orderId)}/cancel`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ unpaid_only: true }),
        }
      ).catch(() => null);
      if (cancelRes?.status === 409) {
        const cancelJson = (await cancelRes.json().catch(() => ({}))) as {
          code?: string;
        };
        if (cancelJson.code === "ORDER_ALREADY_PAID") {
          setCartItems([]);
          setCartRest(null);
          clearSavedCart();
          checkoutIdempRef.current = null;
          setSelectedRest(null);
          setPayuFallbackUrl(null);
          setPendingPayuBoltRetry(null);
          setPaymentError(null);
          setTab("orders");
          await Promise.all([loadMe(), loadOrders(), loadWallet()]);
          setTrackingOrderId(orderId);
          await loadOrderDetail(orderId);
          return;
        }
      }
      await Promise.all([loadMe(), loadWallet(), loadOrders()]);
      checkoutIdempRef.current = null;
      setPendingPayuBoltRetry(null);
      setPayuFallbackUrl(null);
      openCheckout();
      setPaymentError(
        outcome.status === "failed"
          ? outcome.error
          : "Payment cancelled — your cart is still saved."
      );
      return;
    }

    // Fallback (Bolt SDK blocked or init error): keep unpaid order ready for retry or hosted page
    setPendingPayuBoltRetry({ boltPayload, orderId, paymentUrl, attemptSig });
    setPayuFallbackUrl(paymentUrl);
    openCheckout();
    setPaymentError(outcome.error);
  }

  async function handleRetryPayuModal() {
    if (!pendingPayuBoltRetry || payuRetrying) return;
    setPayuRetrying(true);
    setPaymentError(null);
    setCheckoutOpen(false);
    try {
      await runPayuBoltAttempt({
        ...pendingPayuBoltRetry,
        forceReload: true,
      });
    } finally {
      setPayuRetrying(false);
    }
  }

  async function handlePlaceOrder() {
    if (!cartRest || cartItems.length === 0 || !quote || placingRef.current) return;
    if (me && me.user.phone_verified === false) {
      setPhoneVerifyReason("checkout");
      setPhoneVerifyOpen(true);
      return;
    }
    if (activeDeliveryLat === null || activeDeliveryLng === null || !addressValidationResult.valid) {
      setPaymentError(
        !addressValidationResult.valid
          ? addressValidationResult.message
          : "Please set your delivery location before placing an order."
      );
      return;
    }

    const itemsSig = [...cartItems]
      .sort((a, b) => a.menu_item_id.localeCompare(b.menu_item_id))
      .map((i) => `${i.menu_item_id}:${i.qty}`)
      .join(",");
    const attemptSig = `${cartRest.id}|${itemsSig}|${activeDeliveryLat.toFixed(
      5
    )},${activeDeliveryLng.toFixed(5)}|${shouldUseWallet ? "1" : "0"}|${tipPaise}`;

    // If Bolt failed earlier for this exact order attempt, auto-fallback cleanly to hosted PayU page
    if (
      pendingPayuBoltRetry &&
      pendingPayuBoltRetry.attemptSig === attemptSig &&
      pendingPayuBoltRetry.paymentUrl
    ) {
      window.location.href = pendingPayuBoltRetry.paymentUrl;
      return;
    }

    placingRef.current = true;
    setPlacingOrder(true);
    setQuoteError(null);
    setPaymentError(null);
    setCheckoutNotice(null);

    // Sync latest checkout address edits to header & user-scoped storage immediately
    persistDraftLocation(
      {
        ...addressDraft,
        lat: activeDeliveryLat,
        lng: activeDeliveryLng,
      },
      addressDraft.location_source === "GPS"
    );

    if (!checkoutIdempRef.current || checkoutIdempRef.current.sig !== attemptSig) {
      checkoutIdempRef.current = {
        sig: attemptSig,
        key: makeClientIdempotencyKey("ord"),
      };
    }

    try {
      const res = await fetch("/api/orders/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          restaurant_id: cartRest.id,
          items: cartItems.map((i) => ({
            menu_item_id: i.menu_item_id,
            qty: i.qty,
          })),
          delivery_address: addressValidationResult.formattedAddress,
          delivery_lat: activeDeliveryLat,
          delivery_lng: activeDeliveryLng,
          house_flat_no: addressDraft.house_flat_no.trim(),
          building_street: addressDraft.building_street.trim(),
          landmark: addressDraft.landmark.trim(),
          area_locality: addressDraft.area_locality.trim(),
          city: addressDraft.city.trim(),
          pincode: addressDraft.pincode.trim(),
          delivery_accuracy_m: addressDraft.accuracy_m,
          location_source: addressDraft.location_source,
          pin_mismatch_confirmed: addressDraft.pin_mismatch_confirmed,
          use_wallet: shouldUseWallet,
          wallet_only: shouldUseWallet && availableWalletPaise >= quote.total_paise,
          tip_paise: tipPaise,
          client_idempotency_key: checkoutIdempRef.current.key,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        if (res.status === 403 && json.code === "PHONE_VERIFICATION_REQUIRED") {
          setPhoneVerifyReason("checkout");
          setPhoneVerifyOpen(true);
          return;
        }
        if (
          json.code === "ITEM_UNAVAILABLE" ||
          json.code === "RESTAURANT_CLOSED"
        ) {
          setQuote(null);
          void refreshActiveRestaurantAndFeed(cartRest.id);
        }
        throw new Error(json.error ?? "Failed to place order.");
      }

      const orderId = json.order.id as string;
      const orderCode = json.order.order_code as string;

      if (!json.payment?.required) {
        setCartItems([]);
        setCartRest(null);
        clearSavedCart();
        checkoutIdempRef.current = null;
        setSelectedRest(null);
        setCheckoutOpen(false);
        setTab("orders");
        await Promise.all([loadMe(), loadOrders(), loadWallet()]);
        setTrackingOrderId(orderId);
        await loadOrderDetail(orderId);
      } else if (json.payment.mode === "mock") {
        if (mockModeEnabled) {
          setCheckoutOpen(false);
          setMockPayModal({
            orderId,
            orderCode,
            upiPayablePaise: json.payment.upi_payable_paise as number,
          });
        } else {
          setCheckoutNotice(
            `Order ${orderCode} created. Online UPI checkout requires PAYMENT_MODE set to sandbox or live with active payment gateway keys.`
          );
          await Promise.all([loadMe(), loadOrders()]);
        }
      } else if (
        json.payment.mode === "sandbox" ||
        json.payment.mode === "live"
      ) {
        const provider = (json.payment.provider as string | undefined) ?? "payu";
        const paymentUrl = (json.payment.payment_url as string | null) ?? null;
        const payuBolt = (json.payment.payu_bolt as PayuBoltPayload | undefined) ?? null;
        setPayuFallbackUrl(null);

        if (provider === "payu" && payuBolt) {
          setCheckoutOpen(false);
          await runPayuBoltAttempt({
            boltPayload: payuBolt,
            orderId,
            paymentUrl,
            attemptSig,
          });
          return;
        }

        if (provider === "razorpay") {
          const rzpOrderId =
            (json.payment.razorpay_order_id as string | undefined) ??
            (json.payment.payment_session_id as string | undefined) ??
            "";
          const rzpKeyId =
            (json.payment.key_id as string | undefined) ??
            process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID ??
            "";
          const upiAmount =
            (json.payment.amount as number | undefined) ??
            (json.payment.upi_payable_paise as number);

          if (!rzpOrderId || !rzpKeyId) {
            setPaymentError("Razorpay checkout keys are not configured.");
            return;
          }

          setCheckoutOpen(false);
          const outcome = await openAndVerifyRazorpayCheckout({
            keyId: rzpKeyId,
            razorpayOrderId: rzpOrderId,
            amountPaise: upiAmount,
            description: `Order ${orderCode}`,
            orderId,
            prefill: {
              name: me?.user.full_name ?? null,
              contact: me?.user.phone ?? null,
            },
          });

          if (outcome.status === "verified") {
            setCartItems([]);
            setCartRest(null);
            clearSavedCart();
            checkoutIdempRef.current = null;
            setSelectedRest(null);
            setTab("orders");
            await Promise.all([loadMe(), loadOrders(), loadWallet()]);
            setTrackingOrderId(orderId);
            await loadOrderDetail(orderId);
            return;
          }

          // Dismissed or failed: cancel CREATED order cleanly so held wallet credits release
          await fetch(`/api/orders/${encodeURIComponent(orderId)}/cancel`, {
            method: "POST",
          }).catch(() => undefined);
          await Promise.all([loadMe(), loadWallet(), loadOrders()]);
          checkoutIdempRef.current = null;
          openCheckout();
          setPaymentError(
            outcome.status === "failed"
              ? outcome.error
              : "Payment cancelled — your cart is still saved."
          );
          return;
        }

        let launched = false;
        if (provider !== "cashfree" && paymentUrl) {
          window.location.href = paymentUrl;
          launched = true;
        } else if (provider === "cashfree") {
          launched = await launchCashfreeCheckout(
            json.payment.payment_session_id as string,
            json.payment.mode as "sandbox" | "live",
            paymentUrl
          );
        } else if (paymentUrl) {
          window.location.href = paymentUrl;
          launched = true;
        }
        if (!launched) {
          // Cancel abandoned CREATED order immediately so applied refund credits are released
          await fetch(`/api/orders/${encodeURIComponent(orderId)}/cancel`, {
            method: "POST",
          }).catch(() => undefined);
          await Promise.all([loadMe(), loadWallet(), loadOrders()]);
          checkoutIdempRef.current = null;
          setPaymentError(
            "Payment window could not be opened. Your cart is still saved — please try again."
          );
        }
      } else if (json.payment.payment_url) {
        window.open(
          json.payment.payment_url as string,
          "_blank",
          "noopener,noreferrer"
        );
        setCheckoutOpen(false);
        setTab("orders");
        setTrackingOrderId(orderId);
        await loadOrderDetail(orderId);
      }
    } catch (err) {
      setPaymentError(
        err instanceof Error ? err.message : "Could not place order."
      );
    } finally {
      setPlacingOrder(false);
      placingRef.current = false;
    }
  }

  async function handleMockPayment(outcome: "SUCCESS" | "FAILED") {
    if (!mockPayModal) return;
    setMockPayBusy(true);
    try {
      const res = await fetch("/api/payments/mock-complete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ order_id: mockPayModal.orderId, outcome }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Mock completion failed.");

      const orderId = mockPayModal.orderId;
      setMockPayModal(null);
      if (outcome === "SUCCESS") {
        setCartItems([]);
        setCartRest(null);
        clearSavedCart();
        checkoutIdempRef.current = null;
        setSelectedRest(null);
        setTab("orders");
        await Promise.all([loadMe(), loadOrders(), loadWallet()]);
        setTrackingOrderId(orderId);
        await loadOrderDetail(orderId);
      } else {
        checkoutIdempRef.current = null;
        await Promise.all([loadMe(), loadOrders(), loadWallet()]);
        setPaymentError(
          "Mock UPI failed — any applied refund credits were released back."
        );
        openCheckout();
      }
    } catch (err) {
      setPaymentError(
        err instanceof Error ? err.message : "Mock payment error."
      );
    } finally {
      setMockPayBusy(false);
    }
  }

  async function launchCashfreeCheckout(
    paymentSessionId: string,
    mode: "sandbox" | "live",
    fallbackUrl: string | null
  ): Promise<boolean> {
    try {
      const { load } = await import("@cashfreepayments/cashfree-js");
      const cashfree = await load({
        mode: mode === "live" ? "production" : "sandbox",
      });
      await cashfree.checkout({
        paymentSessionId,
        redirectTarget: "_self",
      });
      return true;
    } catch {
      if (fallbackUrl) {
        window.location.href = fallbackUrl;
        return true;
      }
      return false;
    }
  }

  async function handleGatewayTopUp(amountPaise: number) {
    if (gatewayTopUpRef.current) return;
    gatewayTopUpRef.current = true;
    setToppingUp(true);
    setWalletMsg(null);
    setWalletError(null);
    try {
      const res = await fetch("/api/wallet/topup/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount_paise: amountPaise,
          client_idempotency_key: makeClientIdempotencyKey("wallet_topup"),
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        error?: string;
        topup_order_id?: string;
        amount_paise?: number;
        amount?: number;
        key_id?: string | null;
        razorpay_order_id?: string | null;
        mode?: "mock" | "sandbox" | "live";
        provider?: "payu" | "razorpay" | "instamojo" | "cashfree";
        payment_session_id?: string | null;
        payment_url?: string | null;
        payu_bolt?: PayuBoltPayload | null;
      };
      if (!res.ok) {
        setWalletError(json.error ?? "Could not start wallet top-up.");
        return;
      }

      const provider = json.provider ?? walletData?.payment_provider ?? "payu";
      const paymentUrl = json.payment_url ?? null;

      if (provider === "payu" && json.payu_bolt && json.topup_order_id) {
        const outcome = await openAndVerifyPayuBoltCheckout({
          boltPayload: json.payu_bolt,
          topupOrderId: json.topup_order_id,
          onVerifying: () => setPayuVerifying(true),
        });
        setPayuVerifying(false);
        if (outcome.status === "verified") {
          setCustomTopupRupees("");
          setWalletMsg(
            `Added ${formatINR(json.amount ?? json.amount_paise ?? amountPaise)} via PayU India!`
          );
          await Promise.all([loadMe(), loadWallet()]);
        } else if (outcome.status === "cancelled") {
          setWalletMsg("Top-up cancelled. No amount was added.");
        } else if (outcome.status === "failed") {
          setWalletError(outcome.error);
        } else if (paymentUrl) {
          window.location.href = paymentUrl;
        } else {
          setWalletError(outcome.error);
        }
        return;
      }

      if (provider === "razorpay") {
        const rzpOrderId =
          json.razorpay_order_id ?? json.payment_session_id ?? "";
        const rzpKeyId =
          json.key_id ?? process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID ?? "";
        if (!rzpOrderId || !rzpKeyId) {
          setWalletError("Razorpay checkout keys are not configured.");
          return;
        }
        const outcome = await openAndVerifyRazorpayCheckout({
          keyId: rzpKeyId,
          razorpayOrderId: rzpOrderId,
          amountPaise: json.amount ?? json.amount_paise ?? amountPaise,
          description: "Food Direct Wallet Top-Up",
          topupOrderId: json.topup_order_id,
          prefill: {
            name: me?.user.full_name ?? null,
            contact: me?.user.phone ?? null,
          },
        });
        if (outcome.status === "verified") {
          setCustomTopupRupees("");
          setWalletMsg(
            `Added ${formatINR(json.amount ?? json.amount_paise ?? amountPaise)} via Razorpay!`
          );
          await Promise.all([loadMe(), loadWallet()]);
        } else if (outcome.status === "failed") {
          setWalletError(outcome.error);
        } else {
          setWalletMsg("Top-up cancelled. No amount was added.");
        }
        return;
      }

      if (provider !== "cashfree" && paymentUrl) {
        window.location.href = paymentUrl;
        return;
      }
      if (provider === "cashfree" && json.payment_session_id) {
        const launchMode =
          json.mode === "live" || json.mode === "sandbox"
            ? json.mode
            : paymentMode === "live"
              ? "live"
              : "sandbox";
        const launched = await launchCashfreeCheckout(
          json.payment_session_id,
          launchMode,
          paymentUrl
        );
        if (launched) return;
      }
      if (paymentUrl) {
        window.location.href = paymentUrl;
        return;
      }
      setWalletError(
        "Payment window could not be opened. Please try again in a moment."
      );
    } catch (err) {
      setWalletError(
        err instanceof Error ? err.message : "Could not start wallet top-up."
      );
    } finally {
      setToppingUp(false);
      gatewayTopUpRef.current = false;
    }
  }

  async function handleCustomGatewayTopUp() {
    setWalletError(null);
    setWalletMsg(null);
    const trimmed = customTopupRupees.trim();
    let paise: number;
    try {
      paise = rupeesToPaise(trimmed);
    } catch {
      setWalletError("Enter a valid Rupee amount (e.g. 250 or 250.00).");
      return;
    }
    if (paise < 1000 || paise > 500000) {
      setWalletError("Top-up amount must be between ₹10 and ₹5,000.");
      return;
    }
    await handleGatewayTopUp(paise);
  }

  async function handleMockTopUp(amountPaise: number) {
    if (mockTopUpRef.current) return;
    mockTopUpRef.current = true;
    setToppingUp(true);
    setWalletMsg(null);
    setWalletError(null);
    try {
      const res = await fetch("/api/wallet/mock-topup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amount_paise: amountPaise,
          client_idempotency_key: makeClientIdempotencyKey("mock_credit"),
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Failed to add test credit.");
      setWalletMsg(
        `Added ${formatINR(amountPaise)} test credit (mock mode).`
      );
      await Promise.all([loadMe(), loadWallet()]);
    } catch (err) {
      setWalletMsg(
        err instanceof Error ? err.message : "Failed to add test credit."
      );
    } finally {
      setToppingUp(false);
      mockTopUpRef.current = false;
    }
  }

  async function handleReorder(order: OrderSummary) {
    if (!order.restaurant?.id) {
      setReorderNotice("Could not find the restaurant for this order.");
      return;
    }
    setReorderingOrderId(order.id);
    setReorderNotice(null);
    try {
      const [detailRes, menuRes] = await Promise.all([
        fetch(`/api/orders/${encodeURIComponent(order.id)}`, {
          cache: "no-store",
        }),
        fetch(`/api/restaurants/${encodeURIComponent(order.restaurant.id)}`, {
          cache: "no-store",
        }),
      ]);
      if (!detailRes.ok || !menuRes.ok) {
        throw new Error("Could not load past order items or live menu.");
      }
      const detailJson = (await detailRes.json()) as OrderDetailPayload;
      const menuJson = (await menuRes.json()) as {
        restaurant?: { id: string; name: string; is_open?: boolean };
        menu_items?: MenuDishItem[];
      };
      if (menuJson.restaurant?.is_open === false) {
        setReorderNotice(
          `${menuJson.restaurant.name} is currently closed. Try again when the kitchen reopens.`
        );
        return;
      }
      const { items, skippedNames } = buildReorderCartItems(
        detailJson.items ?? [],
        menuJson.menu_items ?? []
      );
      if (items.length === 0) {
        setReorderNotice(
          "None of the items from that order are currently available."
        );
        return;
      }
      setCartRest({
        id: order.restaurant.id,
        name: menuJson.restaurant?.name ?? order.restaurant.name,
      });
      setCartItems(items);
      if (skippedNames.length > 0) {
        setCheckoutNotice(
          `Skipped unavailable items: ${skippedNames.join(", ")}.`
        );
      } else {
        setCheckoutNotice(null);
      }
      openCheckout();
    } catch (err) {
      setReorderNotice(
        err instanceof Error ? err.message : "Could not reorder right now."
      );
    } finally {
      setReorderingOrderId(null);
    }
  }

  async function handleCancelOrder() {
    if (!trackingDetail) return;
    setCancelling(true);
    setCancelError(null);
    try {
      const res = await fetch(`/api/orders/${trackingDetail.order.id}/cancel`, {
        method: "POST",
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(json.error ?? "Could not cancel order.");
      setCancelConfirmOpen(false);
      await Promise.all([
        loadMe(),
        loadOrders(),
        loadWallet(),
        loadOrderDetail(trackingDetail.order.id, true),
      ]);
    } catch (err) {
      setCancelError(
        err instanceof Error
          ? err.message
          : "Could not cancel this order. Please try again."
      );
    } finally {
      setCancelling(false);
    }
  }

  async function handleSignOut() {
    setProfileMenuOpen(false);
    await fetch("/api/auth/logout", {
      method: "POST",
      credentials: "same-origin",
    }).catch(() => undefined);
    try {
      const supabase = createSupabaseBrowserClient();
      await supabase.auth.signOut();
    } catch {
      // Ignore if public env unavailable
    }
    clearSavedCustomerLocation(me?.user.id ?? null);
    hasFreshGpsFixRef.current = false;
    setDetectedLocation(null);
    setSavedAddresses([]);
    setAddressDraft({
      house_flat_no: "",
      building_street: "",
      landmark: "",
      area_locality: "",
      city: "",
      pincode: "",
      lat: null,
      lng: null,
      accuracy_m: null,
      location_source: "MAP_PIN",
      pin_mismatch_confirmed: false,
    });
    setMe(null);
    setOrders([]);
    setWalletData(null);
    setTab("explore");
    window.location.replace("/login?next=/app");
  }

  function buildLocationFromDraft(
    nextDraft: StructuredAddressDraft,
    isGpsVerified: boolean
  ): CustomerLocation | null {
    if (
      typeof nextDraft.lat !== "number" ||
      typeof nextDraft.lng !== "number" ||
      isNullIsland(nextDraft.lat, nextDraft.lng)
    ) {
      return null;
    }
    const loc: CustomerLocation = {
      area:
        nextDraft.area_locality.trim() ||
        nextDraft.building_street.trim() ||
        nextDraft.city.trim() ||
        "Pinned Location",
      formattedAddress: "",
      street: nextDraft.building_street.trim(),
      house_flat_no: nextDraft.house_flat_no.trim(),
      building_street: nextDraft.building_street.trim(),
      area_locality: nextDraft.area_locality.trim(),
      city: nextDraft.city.trim(),
      state: detectedLocation?.state || "Andhra Pradesh",
      pincode: nextDraft.pincode.trim(),
      landmark: nextDraft.landmark.trim(),
      lat: nextDraft.lat,
      lng: nextDraft.lng,
      accuracy_m: nextDraft.accuracy_m,
      location_source: nextDraft.location_source,
      isGpsVerified,
      geocodeFailed: false,
    };
    loc.formattedAddress = composeFullAddress(loc);
    return loc;
  }

  function persistDraftLocation(
    nextDraft: StructuredAddressDraft,
    isGpsVerified: boolean
  ) {
    const loc = buildLocationFromDraft(nextDraft, isGpsVerified);
    if (!loc) return;
    setDetectedLocation(loc);
    saveCustomerLocation(loc, me?.user.id ?? null);
  }

  function scheduleCheckoutDraftPersist(
    nextDraft: StructuredAddressDraft,
    immediate = false
  ) {
    if (checkoutPersistTimerRef.current !== null) {
      window.clearTimeout(checkoutPersistTimerRef.current);
      checkoutPersistTimerRef.current = null;
    }
    if (immediate) {
      persistDraftLocation(nextDraft, nextDraft.location_source === "GPS");
      return;
    }
    checkoutPersistTimerRef.current = window.setTimeout(() => {
      persistDraftLocation(nextDraft, nextDraft.location_source === "GPS");
      checkoutPersistTimerRef.current = null;
    }, 350);
  }

  function openCheckout() {
    setGpsError(null);
    setAddressDraft((prev) => seedCheckoutAddressDraft(prev, detectedLocation));
    setCheckoutOpen(true);
  }

  function openLocationPicker(focusSearch = false) {
    setGpsError(null);
    setLocationSearchAutoFocus(focusSearch);
    setAddressDraft((prev) => seedCheckoutAddressDraft(prev, detectedLocation));
    setLocationSheetOpen(true);
  }

  function handleSaveCurrentAsLabeled(tag: SavedAddressLabel) {
    const loc = buildLocationFromDraft(
      addressDraft,
      addressDraft.location_source === "GPS"
    );
    if (!loc) {
      setGpsError("Place your pin on the map before saving this address.");
      return;
    }
    const updated = upsertSavedLabeledAddress(
      {
        ...loc,
        id: tag === "Other" ? `other-${Date.now()}` : tag.toLowerCase(),
        tag,
      },
      me?.user.id ?? null
    );
    setSavedAddresses(updated);
    setDetectedLocation(loc);
    saveCustomerLocation(loc, me?.user.id ?? null);
    setGpsError(null);
  }

  function handleSelectSavedAddress(addr: SavedLabeledAddress) {
    suppressNextReverseRef.current = true;
    const nextDraft: StructuredAddressDraft = {
      house_flat_no: addr.house_flat_no ?? "",
      building_street: addr.building_street ?? "",
      landmark: addr.landmark ?? "",
      area_locality: addr.area_locality ?? addr.area ?? "",
      city: addr.city ?? "",
      pincode: addr.pincode ?? "",
      lat: addr.lat,
      lng: addr.lng,
      accuracy_m: addr.accuracy_m ?? null,
      location_source: addr.location_source ?? "MAP_PIN",
      pin_mismatch_confirmed: false,
    };
    setAddressDraft(nextDraft);
    setDetectedLocation(addr);
    saveCustomerLocation(addr, me?.user.id ?? null);
    setGpsError(null);
    window.setTimeout(() => {
      suppressNextReverseRef.current = false;
    }, 650);
  }

  function handleDeleteSavedAddress(id: string) {
    setSavedAddresses(deleteSavedLabeledAddress(id, me?.user.id ?? null));
  }

  async function handleDetectGps() {
    if (detectingGps) return;
    setDetectingGps(true);
    setGpsError(null);
    try {
      const result = await detectPresentAddress();
      if (!result.ok) {
        setGpsError(result.message);
        return;
      }
      hasFreshGpsFixRef.current = true;
      const loc = result.location;
      const nextDraft: StructuredAddressDraft = {
        house_flat_no: loc.house_flat_no || "",
        building_street: loc.building_street || "",
        landmark: "",
        area_locality: loc.area_locality || "",
        city: loc.city || "",
        pincode: loc.pincode || "",
        lat: loc.lat,
        lng: loc.lng,
        accuracy_m: loc.accuracy_m ?? null,
        location_source: "GPS",
        pin_mismatch_confirmed: false,
      };
      setAddressDraft(nextDraft);
      setDetectedLocation(loc);
      saveCustomerLocation(loc, me?.user.id ?? null);
    } finally {
      setDetectingGps(false);
    }
  }

  async function handlePinDragEnd(newLat: number, newLng: number) {
    if (suppressNextReverseRef.current) {
      suppressNextReverseRef.current = false;
      return;
    }
    const movedDraft: StructuredAddressDraft = {
      ...addressDraft,
      lat: newLat,
      lng: newLng,
      location_source: "MAP_PIN",
      accuracy_m: null,
      pin_mismatch_confirmed: false,
    };
    setAddressDraft(movedDraft);
    persistDraftLocation(movedDraft, false);

    const rev = await reverseGeocodeInBrowser(newLat, newLng);
    if (!rev) return;
    const buildingIsDoor = Boolean(
      rev.building && isIndianDoorNumber(rev.building)
    );
    const revHouse = [rev.house_number, buildingIsDoor ? rev.building : ""]
      .filter(Boolean)
      .join(", ")
      .trim();
    const revStreet = [buildingIsDoor ? "" : rev.building, rev.road]
      .filter(Boolean)
      .join(", ")
      .trim();
    const normalizedCity = rev.city.toLowerCase().includes("vijayawada")
      ? "Vijayawada"
      : rev.city;
    setAddressDraft((prev) => {
      const merged: StructuredAddressDraft = {
        ...prev,
        lat: newLat,
        lng: newLng,
        location_source: "MAP_PIN",
        accuracy_m: null,
        house_flat_no: prev.house_flat_no.trim() || revHouse,
        building_street: prev.building_street.trim() || revStreet,
        area_locality: rev.neighbourhood || rev.area || prev.area_locality,
        city: normalizedCity || prev.city,
        pincode: rev.pincode || prev.pincode,
        pin_mismatch_confirmed: false,
      };
      persistDraftLocation(merged, false);
      return merged;
    });
  }

  function handleConfirmDraftLocation() {
    if (!canConfirmBrowsingLocation(addressDraft)) {
      setGpsError("Please place the pin on your delivery location first.");
      return;
    }
    persistDraftLocation(addressDraft, addressDraft.location_source === "GPS");
    setGpsError(null);
    setLocationSheetOpen(false);
  }

  function handleSelectPreset(preset: LocationPreset) {
    suppressNextReverseRef.current = true;
    const nextDraft: StructuredAddressDraft = {
      house_flat_no: "",
      building_street: "",
      landmark: "",
      area_locality: preset.label,
      city: "Vijayawada",
      pincode: "520010",
      lat: preset.lat,
      lng: preset.lng,
      accuracy_m: null,
      location_source: "MAP_PIN",
      pin_mismatch_confirmed: false,
    };
    setAddressDraft(nextDraft);
    persistDraftLocation(nextDraft, false);
    setGpsError(null);
    window.setTimeout(() => {
      suppressNextReverseRef.current = false;
    }, 650);
  }

  const availableCravingIds = useMemo(() => {
    const ids = new Set<string>();
    for (const rest of restaurants) {
      const searchable = [
        rest.name,
        rest.area,
        rest.address,
        ...(rest.categories ?? []),
        ...(rest.dish_names ?? []),
      ]
        .join(" ")
        .toLowerCase();
      for (const craving of CRAVINGS) {
        if (craving.keywords.some((kw) => searchable.includes(kw))) {
          ids.add(craving.id);
        }
      }
    }
    return ids;
  }, [restaurants]);

  useEffect(() => {
    if (
      restaurants.length > 0 &&
      selectedCraving &&
      !availableCravingIds.has(selectedCraving)
    ) {
      setSelectedCraving(null);
    }
  }, [restaurants.length, selectedCraving, availableCravingIds]);

  const filteredRestaurants = useMemo(() => {
    const cravingObj = selectedCraving
      ? CRAVINGS.find((c) => c.id === selectedCraving)
      : null;

    return filterAndSortRestaurants(restaurants, {
      query: restSearch,
      cravingKeywords: cravingObj?.keywords ?? null,
      activeFilters,
      sortMode,
    });
  }, [restaurants, restSearch, selectedCraving, activeFilters, sortMode]);

  const hasActiveControls = hasActiveDiscoveryControls({
    query: restSearch,
    selectedCraving,
    activeFilters,
    sortMode,
  });

  function clearAllDiscoveryFilters() {
    setRestSearch("");
    setSelectedCraving(null);
    setActiveFilters(new Set());
    setSortMode("nearest");
  }

  // Add bottom clearance on CustomerFooter whenever the floating cart bar is visible
  useEffect(() => {
    const hasBar = cartItemCount > 0 && !checkoutOpen;
    document.documentElement.classList.toggle("fd-has-floating-cart", hasBar);
    return () => {
      document.documentElement.classList.remove("fd-has-floating-cart");
    };
  }, [cartItemCount, checkoutOpen]);

  // Isolate Tax Invoice cleanly when printing / saving as PDF
  useEffect(() => {
    const active = Boolean(invoiceOpen && trackingDetail?.tax_invoice);
    document.body.classList.toggle("fd-invoice-open", active);
    return () => {
      document.body.classList.remove("fd-invoice-open");
    };
  }, [invoiceOpen, trackingDetail?.tax_invoice]);

  // Customer mode is open immediately to EVERY authenticated user
  // (including PENDING / REJECTED / SUSPENDED / APPROVED partners & admins).

  return (
    <div className="min-h-dvh bg-white text-[#111827]">
      {/* Sticky Compact Header */}
      <header className="sticky top-0 z-30 border-b border-[#EAECEF] bg-white">
        <div className="mx-auto w-full max-w-md px-4 md:max-w-5xl">
          {/* Row 1: Brand Logo + Delivery Location Selector (Left) + Profile Icon (Right) */}
          <div className="flex h-14 items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2.5">
              <Link
                href="/"
                onClick={() => {
                  setSelectedRest(null);
                  setTab("explore");
                }}
                aria-label="Food Direct Home"
                className="shrink-0"
              >
                <BrandLogo size={32} priority />
              </Link>
              <button
                type="button"
                onClick={() => openLocationPicker(false)}
                className="touch-manipulation hidden min-w-0 items-center gap-1.5 text-left focus:outline-none sm:flex"
              >
                <MapPin className="size-4 shrink-0 fill-[#00A859] text-[#00A859]" />
                <div className="min-w-0">
                  <div className="flex items-center gap-1">
                    <span className="truncate text-[15px] font-extrabold tracking-tight text-[#111827]">
                      {detectedLocation
                        ? detectedLocation.area
                        : "Set Delivery Location"}
                    </span>
                    <ChevronDown className="size-4 shrink-0 text-[#111827]" />
                  </div>
                  <p className="truncate text-[11px] font-medium text-[#686B78]">
                    {detectedLocation
                      ? composeFullAddress(detectedLocation)
                      : "Search area, street, or landmark — or detect GPS"}
                  </p>
                </div>
              </button>
              <span className="text-[15px] font-extrabold tracking-tight text-[#111827] sm:hidden">
                Food Direct
              </span>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              {authLoaded && me && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedRest(null);
                    setTab("wallet");
                  }}
                  className={`hidden items-center gap-1 rounded-full border px-3 py-1.5 text-[12px] font-bold tabular-nums transition-colors sm:inline-flex ${
                    tab === "wallet"
                      ? "border-[#00A859] bg-[#00A859]/10 text-[#008F4C]"
                      : "border-[#EAECEF] bg-[#F4F5F7] text-[#111827] hover:bg-[#EAECEF]"
                  }`}
                >
                  <Wallet className="size-3.5 text-[#00A859]" />
                  <span>{formatINR(me.wallet.cached_balance_paise)}</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setHelpOrderCtx(null);
                  setHelpOpen(true);
                }}
                aria-label="Help & Support"
                className="inline-flex h-9 items-center gap-1.5 rounded-full bg-[#00A859]/10 px-2.5 text-[12px] font-bold text-[#008F4C] transition-colors hover:bg-[#00A859]/20 sm:px-3"
              >
                <Headphones className="size-4 shrink-0" />
                <span className="hidden sm:inline">Help</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setSelectedRest(null);
                  setTab("orders");
                }}
                aria-label="My Orders"
                className={`relative flex size-9 items-center justify-center rounded-full transition-colors ${
                  tab === "orders"
                    ? "bg-[#00A859]/10 text-[#00A859]"
                    : "bg-[#F4F5F7] text-[#111827] hover:bg-[#EAECEF]"
                }`}
              >
                <ReceiptText className="size-[18px]" />
              </button>

              {authLoaded && me ? (
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setProfileMenuOpen((v) => !v)}
                    aria-label="Profile menu"
                    className="flex size-9 items-center justify-center rounded-full bg-[#111827] text-white hover:bg-[#111827]/90"
                  >
                    <User className="size-[18px]" />
                  </button>

                  {profileMenuOpen && (
                    <>
                      <button
                        type="button"
                        aria-label="Close profile menu"
                        onClick={() => setProfileMenuOpen(false)}
                        className="fixed inset-0 z-40 cursor-default"
                      />
                      <div className="absolute right-0 top-11 z-50 w-56 overflow-hidden rounded-2xl border border-[#EAECEF] bg-white p-1.5 shadow-[0_8px_24px_rgba(17,24,39,0.10)]">
                        <div className="border-b border-[#EAECEF] px-3 py-2">
                          <p className="truncate text-[13px] font-bold text-[#111827]">
                            {me.user.full_name || "Food Direct Customer"}
                          </p>
                          {me.user.phone_verified === false ? (
                            <p className="mt-0.5 text-[11px] font-semibold text-amber-700">
                              Phone not verified
                            </p>
                          ) : (
                            <p className="mt-0.5 flex items-center gap-1 text-[11px] font-medium text-[#00A859] tabular-nums">
                              <CheckCircle2 className="size-3 shrink-0" />
                              <span className="truncate">{me.user.phone}</span>
                            </p>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setProfileMenuOpen(false);
                            setEditProfileOpen(true);
                          }}
                          className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-[13px] font-semibold text-[#111827] hover:bg-[#F4F5F7]"
                        >
                          <Pencil className="size-4 text-[#00A859]" />
                          <span>Edit Profile</span>
                        </button>
                        {me.user.phone_verified === false && (
                          <button
                            type="button"
                            onClick={() => {
                              setProfileMenuOpen(false);
                              setPhoneVerifyReason("profile");
                              setPhoneVerifyOpen(true);
                            }}
                            className="flex w-full items-center gap-2 rounded-xl bg-[#25D366]/10 px-3 py-2 text-left text-[12px] font-bold text-[#128C7E] hover:bg-[#25D366]/20"
                          >
                            <MessageCircle className="size-4 shrink-0" />
                            <span>Verify Phone on WhatsApp (Free)</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setProfileMenuOpen(false);
                            setSelectedRest(null);
                            setTab("explore");
                          }}
                          className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-[13px] font-semibold text-[#111827] hover:bg-[#F4F5F7]"
                        >
                          <Search className="size-4 text-[#686B78]" />
                          <span>Explore Food</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setProfileMenuOpen(false);
                            setSelectedRest(null);
                            setTab("orders");
                          }}
                          className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-[13px] font-semibold text-[#111827] hover:bg-[#F4F5F7]"
                        >
                          <ReceiptText className="size-4 text-[#686B78]" />
                          <span>My Orders</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setProfileMenuOpen(false);
                            setSelectedRest(null);
                            setTab("wallet");
                          }}
                          className="flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-[13px] font-semibold text-[#111827] hover:bg-[#F4F5F7]"
                        >
                          <span className="flex items-center gap-2">
                            <Wallet className="size-4 text-[#00A859]" />
                            <span>Refund Credits</span>
                          </span>
                          <span className="text-[12px] font-bold text-[#00A859] tabular-nums">
                            {formatINR(me.wallet.cached_balance_paise)}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setProfileMenuOpen(false);
                            setHelpOrderCtx(null);
                            setHelpOpen(true);
                          }}
                          className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-[13px] font-semibold text-[#111827] hover:bg-[#F4F5F7]"
                        >
                          <Headphones className="size-4 text-[#00A859]" />
                          <span>Help &amp; Support</span>
                        </button>
                        <div className="my-1 border-t border-[#EAECEF]" />
                        <p className="px-3 py-1 text-[10px] font-extrabold tracking-wider text-[#686B78] uppercase">
                          Switch Workspace
                        </p>
                        <Link
                          href="/driver"
                          onClick={() => setProfileMenuOpen(false)}
                          className="flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-[12px] font-semibold text-[#111827] hover:bg-[#F4F5F7]"
                        >
                          <span className="flex items-center gap-2">
                            <Bike className="size-4 text-[#686B78]" />
                            <span>Driver Partner</span>
                          </span>
                          <span className="rounded-full bg-[#F4F5F7] px-1.5 py-0.5 text-[9px] font-bold text-[#686B78]">
                            {me.user.driver_status ?? "NOT_APPLIED"}
                          </span>
                        </Link>
                        <Link
                          href="/merchant"
                          onClick={() => setProfileMenuOpen(false)}
                          className="flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-[12px] font-semibold text-[#111827] hover:bg-[#F4F5F7]"
                        >
                          <span className="flex items-center gap-2">
                            <Store className="size-4 text-[#686B78]" />
                            <span>Restaurant Partner</span>
                          </span>
                          <span className="rounded-full bg-[#F4F5F7] px-1.5 py-0.5 text-[9px] font-bold text-[#686B78]">
                            {me.user.merchant_status ?? "NOT_APPLIED"}
                          </span>
                        </Link>
                        {(me.user.admin_role === "ADMIN" ||
                          me.user.admin_role === "SUPER_ADMIN") && (
                          <Link
                            href="/admin"
                            onClick={() => setProfileMenuOpen(false)}
                            className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-[12px] font-bold text-[#111827] hover:bg-[#F4F5F7]"
                          >
                            <ShieldCheck className="size-4 text-[#00A859]" />
                            <span>Admin Console</span>
                          </Link>
                        )}
                        <div className="my-1 border-t border-[#EAECEF]" />
                        <Link
                          href="/delete-account"
                          onClick={() => setProfileMenuOpen(false)}
                          className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-[12px] font-semibold text-[#686B78] hover:bg-[#F4F5F7] hover:text-[#D32F2F]"
                        >
                          <Trash2 className="size-4" />
                          <span>Delete Account</span>
                        </Link>
                        <button
                          type="button"
                          onClick={() => void handleSignOut()}
                          className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-[13px] font-semibold text-[#D32F2F] hover:bg-[#D32F2F]/5"
                        >
                          <LogOut className="size-4" />
                          <span>Sign Out</span>
                        </button>
                      </div>
                    </>
                  )}
                </div>
              ) : (
                <Link
                  href="/login?next=/app"
                  aria-label="Sign in"
                  className="flex size-9 items-center justify-center rounded-full bg-[#F4F5F7] text-[#111827] hover:bg-[#EAECEF]"
                >
                  <User className="size-[18px]" />
                </Link>
              )}
            </div>
          </div>

          {/* Row 2: Prominent Homepage Location Bar + Dish Search (Home Explore view) */}
          {tab === "explore" && !selectedRest && (
            <div className="space-y-2 pb-3">
              <div className="flex items-center gap-2 rounded-xl border border-[#EAECEF] bg-white p-1.5 pl-3 shadow-[0_2px_8px_rgba(17,24,39,0.04)]">
                <button
                  type="button"
                  onClick={() => openLocationPicker(true)}
                  className="touch-manipulation flex min-w-0 flex-1 items-center gap-2 text-left focus:outline-none"
                >
                  <MapPin className="size-4 shrink-0 fill-[#00A859] text-[#00A859]" />
                  <div className="min-w-0 flex-1">
                    {detectedLocation ? (
                      <>
                        <div className="flex items-center gap-1">
                          <span className="truncate text-[13px] font-extrabold text-[#111827]">
                            {detectedLocation.area}
                          </span>
                          <ChevronDown className="size-3.5 shrink-0 text-[#686B78]" />
                        </div>
                        <p className="truncate text-[11px] font-medium text-[#686B78]">
                          {composeFullAddress(detectedLocation) ||
                            "Tap to adjust pin or add flat details"}
                        </p>
                      </>
                    ) : (
                      <p className="truncate text-[12px] font-medium text-[#686B78]">
                        Search area, street, or landmark — or detect GPS
                      </p>
                    )}
                  </div>
                </button>
                <button
                  type="button"
                  disabled={detectingGps}
                  onClick={() => void handleDetectGps()}
                  className="touch-manipulation inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-[#00A859]/10 px-2.5 text-[11px] font-extrabold text-[#008F4C] transition-colors hover:bg-[#00A859]/20 disabled:opacity-60"
                >
                  {detectingGps ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Navigation className="size-3.5" />
                  )}
                  <span className="hidden min-[380px]:inline">
                    {detectingGps ? "Locating..." : "Detect GPS"}
                  </span>
                </button>
              </div>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-[#686B78]" />
                <input
                  type="text"
                  value={restSearch}
                  onChange={(e) => setRestSearch(e.target.value)}
                  aria-label="Search restaurants or dishes"
                  placeholder="Search 'Biryani', 'Dosa', 'Under ₹99'..."
                  className="h-11 w-full rounded-xl bg-[#F4F5F7] pl-10 pr-9 text-[13px] font-medium text-[#111827] placeholder:text-[#686B78] focus:outline-none focus:ring-2 focus:ring-[#00A859]/35"
                />
                {restSearch && (
                  <button
                    type="button"
                    onClick={() => setRestSearch("")}
                    aria-label="Clear search"
                    className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full p-0.5 text-[#686B78] hover:bg-[#EAECEF]"
                  >
                    <X className="size-4" />
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Persistent Sticky Top Live Order Highlighter Banner */}
        {activeBannerOrder && (
          <ActiveOrderStickyBanner
            order={activeBannerOrder}
            driverLocation={
              trackingDetail?.order.id === activeBannerOrder.id
                ? (trackingDetail.driver_location ?? bannerDriverLocation ?? null)
                : (bannerDriverLocation ?? null)
            }
            isArrivalHighlighted={
              arrivalHighlightOrderId === activeBannerOrder.id
            }
            onTrack={() => {
              setTrackingOrderId(activeBannerOrder.id);
              setCancelConfirmOpen(false);
              void loadOrderDetail(activeBannerOrder.id);
            }}
          />
        )}
      </header>

      <main
        className={`mx-auto w-full max-w-md px-4 pt-5 md:max-w-5xl ${
          cartItemCount > 0 && !checkoutOpen ? "pb-24" : "pb-8"
        }`}
      >
        {authLoaded &&
          me &&
          me.user.phone_verified === false && (
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#25D366]/40 bg-[#25D366]/10 px-4 py-3">
              <div className="flex items-start gap-2.5 text-[13px]">
                <MessageCircle className="mt-0.5 size-4 shrink-0 text-[#128C7E]" />
                <div>
                  <p className="font-extrabold text-[#111827]">
                    Verify your WhatsApp number (Free)
                  </p>
                  <p className="text-[12px] font-medium text-[#686B78]">
                    Required once before placing an order — send a 1-tap code on
                    WhatsApp.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setPhoneVerifyReason("profile");
                  setPhoneVerifyOpen(true);
                }}
                className="h-9 shrink-0 rounded-xl bg-[#25D366] px-3.5 text-[12px] font-extrabold text-white transition-colors hover:bg-[#1EBE5D]"
              >
                Verify on WhatsApp (Free)
              </button>
            </div>
          )}

        {/* HOME EXPLORE TAB */}
        {tab === "explore" && !selectedRest && (
          <div className="space-y-6">
            {/* Fallback Location Disclosure or Out-of-Zone Warning */}
            {gpsError && (
              <div className="flex items-start gap-2 rounded-xl border border-[#D32F2F]/25 bg-[#D32F2F]/5 px-3.5 py-2.5 text-[12px] font-medium text-[#D32F2F]">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                <span>{gpsError}</span>
              </div>
            )}
            {!detectedLocation ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#00A859]/20 bg-[#00A859]/6 px-3.5 py-2.5 text-[12px]">
                <span className="font-medium text-[#111827]">
                  Showing kitchens near <strong>Benz Circle</strong> (default) —
                  set your location for accurate distance &amp; delivery fee.
                </span>
                <button
                  type="button"
                  onClick={() => openLocationPicker(true)}
                  className="touch-manipulation shrink-0 rounded-lg bg-[#00A859] px-3 py-1 text-[11px] font-extrabold text-white hover:bg-[#008F4C]"
                >
                  Set location
                </button>
              </div>
            ) : (
              isOutsidePilotZone(detectedLocation.lat, detectedLocation.lng) && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-[12px] text-amber-950">
                  <span className="flex items-center gap-2 font-medium">
                    <AlertTriangle className="size-4 shrink-0 text-amber-700" />
                    <span>
                      Your pinned location is outside the Vijayawada delivery
                      zone — showing kitchens near central Vijayawada.
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() => openLocationPicker(true)}
                    className="touch-manipulation shrink-0 rounded-lg border border-amber-400 bg-white px-2.5 py-1 text-[11px] font-bold text-amber-900 hover:bg-amber-100"
                  >
                    Change pin
                  </button>
                </div>
              )
            )}

            {/* Craving Carousel */}
            <CravingCarousel
              loading={restLoading}
              selectedCraving={selectedCraving}
              onSelectCraving={setSelectedCraving}
              availableCravingIds={
                restaurants.length > 0 ? availableCravingIds : undefined
              }
            />

            {/* Static trust chips + real interactive filter/sort pills */}
            <div className="-mt-2">
              <FilterPills
                activeFilters={activeFilters}
                onToggleFilter={toggleFilter}
                sortMode={sortMode}
                onCycleSort={() =>
                  setSortMode((prev) =>
                    prev === "nearest" ? "priceLowToHigh" : "nearest"
                  )
                }
                hasActiveControls={hasActiveControls}
                onClearAll={clearAllDiscoveryFilters}
              />
            </div>

            {/* Restaurant Feed */}
            <section aria-labelledby="restaurants-heading" className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h2
                    id="restaurants-heading"
                    className="text-[18px] font-extrabold tracking-tight text-[#111827]"
                  >
                    Restaurants near you
                  </h2>
                  <span className="rounded-full bg-[#FF2E7E]/10 px-2 py-0.5 text-[11px] font-extrabold text-[#FF2E7E]">
                    0% Markup
                  </span>
                </div>
                {!restLoading && (
                  <span className="text-[12px] font-semibold text-[#686B78] tabular-nums">
                    {filteredRestaurants.filter((r) => r.is_open).length} open
                  </span>
                )}
              </div>

              {restLoading ? (
                <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
                  {[0, 1, 2].map((i) => (
                    <div key={i} className="space-y-2.5">
                      <div className="aspect-[16/10] w-full animate-pulse rounded-2xl bg-[#F4F5F7]" />
                      <div className="h-4 w-3/4 animate-pulse rounded bg-[#F4F5F7]" />
                      <div className="h-3 w-1/2 animate-pulse rounded bg-[#F4F5F7]" />
                    </div>
                  ))}
                </div>
              ) : restError ? (
                <div
                  role="alert"
                  className="space-y-3 rounded-2xl border border-[#D32F2F]/25 bg-[#D32F2F]/5 px-4 py-10 text-center"
                >
                  <AlertTriangle className="mx-auto size-6 text-[#D32F2F]" />
                  <div>
                    <p className="text-[15px] font-bold text-[#111827]">
                      Could not load nearby kitchens
                    </p>
                    <p className="mt-1 text-[13px] font-medium text-[#D32F2F]">
                      {restError}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      void loadRestaurants(activeBrowseLat, activeBrowseLng)
                    }
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#00A859] px-5 py-2.5 text-[13px] font-bold text-white hover:bg-[#008F4C]"
                  >
                    <RefreshCw className="size-4" />
                    <span>Retry</span>
                  </button>
                </div>
              ) : restaurants.length === 0 ? (
                <div className="rounded-2xl border border-[#EAECEF] bg-[#F4F5F7]/60 px-4 py-12 text-center">
                  <p className="text-[15px] font-bold text-[#111827]">
                    No kitchens available in this area yet
                  </p>
                  <p className="mt-1 text-[13px] text-[#686B78]">
                    Try moving your delivery pin or check back shortly.
                  </p>
                  <button
                    type="button"
                    onClick={() => openLocationPicker(true)}
                    className="mt-4 rounded-xl bg-[#00A859] px-5 py-2.5 text-[13px] font-bold text-white hover:bg-[#008F4C]"
                  >
                    Change location
                  </button>
                </div>
              ) : filteredRestaurants.length === 0 ? (
                <div className="rounded-2xl border border-[#EAECEF] bg-[#F4F5F7]/60 px-4 py-12 text-center">
                  <p className="text-[15px] font-bold text-[#111827]">
                    No restaurants match your filters
                  </p>
                  <p className="mt-1 text-[13px] text-[#686B78]">
                    Try another craving or clear active filters to browse all
                    kitchens.
                  </p>
                  <button
                    type="button"
                    onClick={clearAllDiscoveryFilters}
                    className="mt-4 rounded-xl bg-[#00A859] px-5 py-2.5 text-[13px] font-bold text-white hover:bg-[#008F4C]"
                  >
                    Clear all filters
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
                  {filteredRestaurants.map((rest, idx) => (
                    <RestaurantCard
                      key={rest.id}
                      restaurant={rest}
                      onSelect={(r) => void openRestaurant(r)}
                      priority={idx < 3}
                    />
                  ))}
                </div>
              )}
            </section>
          </div>
        )}

        {/* SELECTED RESTAURANT MENU */}
        {tab === "explore" && selectedRest && (
          <RestaurantMenuView
            restaurant={selectedRest}
            menuItems={menuItems}
            menuLoading={menuLoading}
            menuError={menuError}
            onRetryMenu={() => void openRestaurant(selectedRest)}
            cartItems={cartItems}
            initialUnder99={activeFilters.has("under99")}
            initialSearch={restSearch}
            onBack={() => {
              setSelectedRest(null);
              setMenuError(null);
            }}
            onAddItem={addItemToCart}
            onUpdateQty={updateCartQty}
          />
        )}

        {/* ORDERS TAB */}
        {tab === "orders" && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setTab("explore")}
                  className="rounded-full bg-[#F4F5F7] px-3 py-1.5 text-[12px] font-bold text-[#111827] hover:bg-[#EAECEF]"
                >
                  ← Food
                </button>
                <h1 className="text-[20px] font-extrabold tracking-tight text-[#111827]">
                  My Orders
                </h1>
              </div>
              {me && (
                <button
                  type="button"
                  onClick={() => void loadOrders()}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[#EAECEF] bg-white px-3 py-1.5 text-[12px] font-bold text-[#111827] hover:bg-[#F4F5F7]"
                >
                  <RefreshCw className="size-3.5" />
                  <span>Refresh</span>
                </button>
              )}
            </div>

            {!me ? (
              <div className="space-y-3 rounded-2xl border border-[#EAECEF] bg-[#F4F5F7]/60 py-10 text-center">
                <p className="text-[13px] font-medium text-[#686B78]">
                  Sign in to view your live orders and Delivery OTPs.
                </p>
                <Link
                  href="/login?next=/app"
                  className="inline-flex h-10 items-center rounded-xl bg-[#00A859] px-6 text-[13px] font-bold text-white hover:bg-[#008F4C]"
                >
                  Sign In
                </Link>
              </div>
            ) : ordersLoading ? (
              <div className="flex items-center justify-center gap-2 py-10 text-[13px] text-[#686B78]">
                <Loader2 className="size-4 animate-spin text-[#00A859]" />
                <span>Loading orders...</span>
              </div>
            ) : orders.length === 0 ? (
              <div className="space-y-3">
                <div className="space-y-3 rounded-2xl border border-[#EAECEF] bg-[#F4F5F7]/60 py-10 text-center">
                  <p className="text-[14px] font-bold text-[#111827]">
                    No orders yet
                  </p>
                  <p className="text-[13px] text-[#686B78]">
                    Browse kitchens near{" "}
                    {detectedLocation?.area ?? "Benz Circle"} to place your first
                    order.
                  </p>
                  <button
                    type="button"
                    onClick={() => setTab("explore")}
                    className="rounded-xl bg-[#00A859] px-5 py-2 text-[13px] font-bold text-white hover:bg-[#008F4C]"
                  >
                    Browse Restaurants
                  </button>
                </div>

                <div className="space-y-3 rounded-2xl border border-[#00A859]/25 bg-[#00A859]/5 p-4 text-center">
                  <div className="flex items-center justify-center gap-2 text-[14px] font-extrabold text-[#111827]">
                    <Headphones className="size-4 text-[#00A859]" />
                    <span>Need Help? Contact Support</span>
                  </div>
                  <p className="text-[12px] text-[#686B78]">
                    Questions about ordering, payments, or refunds? Live support
                    (7 AM – 11 PM IST) is ready to help.
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setHelpOrderCtx(null);
                        setHelpOpen(true);
                      }}
                      className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#111827] px-4 text-[12px] font-bold text-white hover:bg-[#111827]/90"
                    >
                      <Headphones className="size-3.5" />
                      <span>Open Help &amp; Support</span>
                    </button>
                    <a
                      href={buildSupportWhatsAppUrl()}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#00A859] px-4 text-[12px] font-bold text-white hover:bg-[#008F4C]"
                    >
                      <MessageCircle className="size-3.5" />
                      <span>WhatsApp</span>
                    </a>
                    <a
                      href={PRIMARY_SUPPORT_TEL}
                      className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#EAECEF] bg-white px-4 text-[12px] font-bold text-[#111827] hover:bg-[#F4F5F7]"
                    >
                      <Phone className="size-3.5 text-[#00A859]" />
                      <span>{PRIMARY_SUPPORT_PHONE}</span>
                    </a>
                  </div>
                </div>
              </div>
            ) : (
              (() => {
                const filteredOrders = orders.filter((o) => {
                  if (orderFilter === "active") return isActiveOrderStatus(o.status);
                  if (orderFilter === "delivered") return o.status === "DELIVERED";
                  if (orderFilter === "cancelled")
                    return o.status.startsWith("CANCELLED");
                  return true;
                });
                const activeGroup = filteredOrders.filter((o) =>
                  isActiveOrderStatus(o.status)
                );
                const pastGroup = filteredOrders.filter(
                  (o) => !isActiveOrderStatus(o.status)
                );

                const renderOrderCard = (order: OrderSummary) => {
                  const isPast = !isActiveOrderStatus(order.status);
                  return (
                    <div
                      key={order.id}
                      className="w-full rounded-2xl border border-[#EAECEF] bg-white p-4 transition-colors hover:border-[#00A859]"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setTrackingOrderId(order.id);
                          setTrackingError(null);
                          setCancelConfirmOpen(false);
                          setCancelError(null);
                          void loadOrderDetail(order.id);
                        }}
                        className="w-full text-left focus:outline-none"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-[13px] font-bold text-[#111827]">
                            {order.order_code}
                          </span>
                          <span
                            className={`inline-flex rounded-md border px-2 py-0.5 text-[11px] font-bold ${statusPillClass(
                              order.status
                            )}`}
                          >
                            {formatOrderStatusLabel(order.status)}
                          </span>
                        </div>
                        <p className="mt-1.5 text-[15px] font-bold text-[#111827]">
                          {order.restaurant?.name ?? "Restaurant"}
                        </p>
                        <p className="text-[12px] text-[#686B78] tabular-nums">
                          {order.item_count} items •{" "}
                          {new Date(order.created_at).toLocaleString()}
                        </p>
                        {order.status === "OUT_FOR_DELIVERY" &&
                          order.otp_unlocked_at &&
                          order.delivery_otp && (
                            <div className="mt-2 inline-block rounded-lg border border-[#00A859]/30 bg-[#00A859]/10 px-3 py-1 font-mono text-[12px] font-extrabold text-[#008F4C] tabular-nums">
                              Delivery OTP: {order.delivery_otp}
                            </div>
                          )}
                      </button>

                      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[#EAECEF] pt-2.5 text-[12px]">
                        <span className="text-[#686B78] tabular-nums">
                          Credits {formatINR(order.wallet_used_paise)} • UPI{" "}
                          {formatINR(order.upi_paid_paise)}
                        </span>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {isPast && order.restaurant?.id && (
                            <button
                              type="button"
                              disabled={reorderingOrderId === order.id}
                              onClick={() => void handleReorder(order)}
                              className="inline-flex items-center gap-1 rounded-full border border-[#00A859]/40 bg-[#00A859]/10 px-2.5 py-0.5 text-[11px] font-bold text-[#008F4C] hover:bg-[#00A859]/20 disabled:opacity-50"
                            >
                              {reorderingOrderId === order.id ? (
                                <Loader2 className="size-3 animate-spin" />
                              ) : (
                                <RotateCcw className="size-3" />
                              )}
                              <span>Reorder</span>
                            </button>
                          )}
                          {order.status === "DELIVERED" && (
                            <button
                              type="button"
                              onClick={() => {
                                setTrackingOrderId(order.id);
                                setTrackingError(null);
                                setCancelConfirmOpen(false);
                                setInvoiceOpen(true);
                                void loadOrderDetail(order.id);
                              }}
                              className="inline-flex items-center gap-1 rounded-full border border-[#EAECEF] bg-[#F4F5F7] px-2.5 py-0.5 text-[11px] font-bold text-[#111827] hover:bg-[#EAECEF]"
                            >
                              <ReceiptText className="size-3" />
                              <span>Invoice</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setHelpOrderCtx({
                                id: order.id,
                                code: order.order_code,
                                driverPhone: order.driver_phone ?? null,
                              });
                              setHelpOpen(true);
                            }}
                            className="rounded-full border border-[#00A859]/30 bg-[#00A859]/5 px-2.5 py-0.5 text-[11px] font-bold text-[#008F4C] hover:bg-[#00A859]/15"
                          >
                            Help
                          </button>
                          <span className="ml-1 text-[14px] font-extrabold text-[#111827] tabular-nums">
                            {formatINR(order.total_paise)}
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                };

                return (
                  <div className="space-y-4">
                    <div className="flex flex-wrap gap-1.5">
                      {(
                        [
                          { id: "all", label: "All" },
                          { id: "active", label: "Active" },
                          { id: "delivered", label: "Delivered" },
                          { id: "cancelled", label: "Cancelled" },
                        ] as const
                      ).map((pill) => (
                        <button
                          key={pill.id}
                          type="button"
                          onClick={() => setOrderFilter(pill.id)}
                          className={`rounded-full border px-3 py-1 text-[12px] font-bold transition-colors ${
                            orderFilter === pill.id
                              ? "border-[#111827] bg-[#111827] text-white"
                              : "border-[#EAECEF] bg-white text-[#686B78] hover:bg-[#F4F5F7]"
                          }`}
                        >
                          {pill.label}
                        </button>
                      ))}
                    </div>

                    {reorderNotice && (
                      <div className="flex items-start justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-[12px] font-medium text-amber-950">
                        <span>{reorderNotice}</span>
                        <button
                          type="button"
                          onClick={() => setReorderNotice(null)}
                          aria-label="Dismiss reorder notice"
                          className="text-amber-800 hover:text-amber-950"
                        >
                          <X className="size-3.5" />
                        </button>
                      </div>
                    )}

                    {filteredOrders.length === 0 ? (
                      <div className="rounded-2xl border border-[#EAECEF] bg-[#F4F5F7]/60 px-4 py-8 text-center text-[13px] font-medium text-[#686B78]">
                        No orders in this filter yet.
                      </div>
                    ) : orderFilter === "all" ? (
                      <div className="space-y-5">
                        {activeGroup.length > 0 && (
                          <div className="space-y-2.5">
                            <h2 className="text-[12px] font-extrabold tracking-wide text-[#008F4C] uppercase">
                              Active Orders ({activeGroup.length})
                            </h2>
                            <div className="space-y-3">
                              {activeGroup.map(renderOrderCard)}
                            </div>
                          </div>
                        )}
                        {pastGroup.length > 0 && (
                          <div className="space-y-2.5">
                            <h2 className="text-[12px] font-extrabold tracking-wide text-[#686B78] uppercase">
                              Past Orders ({pastGroup.length})
                            </h2>
                            <div className="space-y-3">
                              {pastGroup.map(renderOrderCard)}
                            </div>
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="space-y-3">
                        {filteredOrders.map(renderOrderCard)}
                      </div>
                    )}

                    {ordersHasMore && ordersNextOffset !== null && (
                      <button
                        type="button"
                        disabled={loadingMoreOrders}
                        onClick={() =>
                          void loadOrders({
                            append: true,
                            offset: ordersNextOffset,
                          })
                        }
                        className="flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-[#EAECEF] bg-white text-[12px] font-bold text-[#111827] hover:bg-[#F4F5F7] disabled:opacity-50"
                      >
                        {loadingMoreOrders ? (
                          <>
                            <Loader2 className="size-3.5 animate-spin text-[#00A859]" />
                            <span>Loading more...</span>
                          </>
                        ) : (
                          <span>Load More Orders</span>
                        )}
                      </button>
                    )}
                  </div>
                );
              })()
            )}
          </div>
        )}

        {/* REFUND CREDITS TAB */}
        {tab === "wallet" && (
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setTab("explore")}
                  className="rounded-full bg-[#F4F5F7] px-3 py-1.5 text-[12px] font-bold text-[#111827] hover:bg-[#EAECEF]"
                >
                  ← Food
                </button>
                <h1 className="text-[20px] font-extrabold tracking-tight text-[#111827]">
                  Food Direct Refund Credits
                </h1>
              </div>
              {me && (
                <button
                  type="button"
                  disabled={walletLoading}
                  onClick={() => void loadWallet()}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[#EAECEF] bg-white px-3 py-1.5 text-[12px] font-bold text-[#111827] hover:bg-[#F4F5F7] disabled:opacity-50"
                >
                  <RefreshCw
                    className={`size-3.5 ${walletLoading ? "animate-spin" : ""}`}
                  />
                  <span>Refresh</span>
                </button>
              )}
            </div>

            {!me ? (
              <div className="space-y-3 rounded-2xl border border-[#EAECEF] bg-[#F4F5F7]/60 py-10 text-center">
                <p className="text-[13px] font-medium text-[#686B78]">
                  Sign in to view your refund credits balance and ledger
                  history.
                </p>
                <Link
                  href="/login?next=/app"
                  className="inline-flex h-10 items-center rounded-xl bg-[#00A859] px-6 text-[13px] font-bold text-white hover:bg-[#008F4C]"
                >
                  Sign In
                </Link>
              </div>
            ) : (
              <>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="rounded-2xl bg-[#00A859] p-5 text-white">
                    <p className="text-[11px] font-bold tracking-wide text-white/85 uppercase">
                      {walletData?.wallet_topup_enabled === true
                        ? "Available Wallet Balance"
                        : "Available Refund Credits"}
                    </p>
                    <p className="mt-1 text-3xl font-extrabold tabular-nums">
                      {formatINR(
                        walletData?.cached_balance_paise ??
                          me.wallet.cached_balance_paise
                      )}
                    </p>
                  </div>
                  <div className="rounded-2xl border border-[#EAECEF] bg-[#F4F5F7] p-5">
                    <p className="text-[11px] font-bold tracking-wide text-[#686B78] uppercase">
                      Held (Checkout / Withdrawal)
                    </p>
                    <p className="mt-1 text-3xl font-extrabold text-[#111827] tabular-nums">
                      {formatINR(
                        walletData?.held_balance_paise ??
                          me.wallet.held_balance_paise
                      )}
                    </p>
                  </div>
                </div>

                {mockModeEnabled && walletData?.wallet_topup_enabled === true ? (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#00A859]/25 bg-[#00A859]/5 p-4">
                    <div>
                      <p className="text-[14px] font-bold text-[#111827]">
                        Add Test Credit (Mock Mode)
                      </p>
                      <p className="text-[12px] text-[#686B78]">
                        Adds local test credits via atomic ledger RPC (disabled
                        in sandbox and live modes).
                      </p>
                    </div>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={toppingUp}
                        onClick={() => void handleMockTopUp(50000)}
                        className="rounded-xl bg-[#00A859] px-3.5 py-2 text-[12px] font-bold text-white tabular-nums hover:bg-[#008F4C] disabled:opacity-50"
                      >
                        + ₹500
                      </button>
                      <button
                        type="button"
                        disabled={toppingUp}
                        onClick={() => void handleMockTopUp(100000)}
                        className="rounded-xl border border-[#00A859] bg-white px-3.5 py-2 text-[12px] font-bold text-[#00A859] tabular-nums hover:bg-[#F4F5F7] disabled:opacity-50"
                      >
                        + ₹1,000
                      </button>
                    </div>
                  </div>
                ) : walletData?.wallet_topup_enabled === true &&
                  (paymentMode === "sandbox" || paymentMode === "live") ? (
                  <div className="space-y-4 rounded-2xl border border-[#EAECEF] bg-white p-4">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <p className="text-[15px] font-extrabold text-[#111827]">
                          Add Money to Wallet
                        </p>
                        <p className="mt-0.5 text-[12px] text-[#686B78]">
                          Pay via PhonePe, Google Pay, UPI, Cards, or NetBanking
                        </p>
                      </div>
                      <span className="inline-flex rounded-full border border-[#EAECEF] bg-[#F4F5F7] px-2.5 py-1 text-[10px] font-bold tracking-wide text-[#111827] uppercase">
                        {walletData?.payment_provider === "razorpay"
                          ? "Razorpay"
                          : walletData?.payment_provider === "cashfree"
                            ? "Cashfree"
                            : walletData?.payment_provider === "instamojo"
                              ? "Instamojo"
                              : "PayU India"}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                      {[10000, 20000, 50000, 100000].map((amt) => (
                        <button
                          key={amt}
                          type="button"
                          disabled={toppingUp}
                          onClick={() => void handleGatewayTopUp(amt)}
                          className="h-10 rounded-xl border border-[#00A859] bg-white px-3 text-[13px] font-bold text-[#00A859] tabular-nums hover:bg-[#00A859]/5 disabled:opacity-50"
                        >
                          + {formatINR(amt)}
                        </button>
                      ))}
                    </div>

                    <form
                      className="flex flex-col gap-2 sm:flex-row"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void handleCustomGatewayTopUp();
                      }}
                    >
                      <input
                        type="text"
                        inputMode="decimal"
                        value={customTopupRupees}
                        onChange={(e) => setCustomTopupRupees(e.target.value)}
                        placeholder="Enter amount (₹10 – ₹5,000)"
                        aria-label="Wallet top-up amount in rupees"
                        disabled={toppingUp}
                        className="h-11 flex-1 rounded-xl border border-[#EAECEF] bg-[#F4F5F7] px-3.5 text-[13px] font-semibold text-[#111827] tabular-nums placeholder:text-[#686B78] focus:border-[#00A859] focus:bg-white focus:outline-none disabled:opacity-50"
                      />
                      <button
                        type="submit"
                        disabled={toppingUp || !customTopupRupees.trim()}
                        className="inline-flex h-11 items-center justify-center gap-2 rounded-xl bg-[#00A859] px-5 text-[13px] font-bold text-white hover:bg-[#008F4C] disabled:opacity-50"
                      >
                        {toppingUp && (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        )}
                        Add Money
                      </button>
                    </form>

                    <p className="text-[11px] leading-relaxed text-[#686B78]">
                      Eligible refunds from cancelled or out-of-stock orders are
                      also credited here automatically and apply at checkout.
                    </p>
                  </div>
                ) : (
                  <div className="rounded-2xl border border-[#EAECEF] bg-[#F4F5F7]/70 p-4">
                    <p className="text-[14px] font-bold text-[#111827]">
                      How Refund Credits Work
                    </p>
                    <p className="mt-1 text-[12px] leading-relaxed text-[#686B78]">
                      Orders are paid directly per order via UPI, card, or net
                      banking. Whenever an order is cancelled or an item is out
                      of stock, eligible refunds appear here automatically. Spend
                      them immediately on your next order, or request a refund
                      back to your original payment source for eligible online
                      orders (usually 5–7 business days via PayU).
                    </p>
                  </div>
                )}

                {walletError && (
                  <div className="rounded-xl border border-[#D32F2F]/30 bg-[#D32F2F]/10 px-4 py-2.5 text-[12px] font-semibold text-[#D32F2F]">
                    {walletError}
                  </div>
                )}

                {walletMsg && (
                  <div className="rounded-xl border border-[#00A859]/25 bg-[#00A859]/10 px-4 py-2.5 text-[12px] font-semibold text-[#008F4C]">
                    {walletMsg}
                  </div>
                )}

                <div className="rounded-2xl border border-[#EAECEF] bg-white p-4">
                  <h2 className="mb-2 text-[14px] font-extrabold text-[#111827]">
                    Ledger History
                  </h2>
                  {walletLoading ? (
                    <p className="py-6 text-center text-[12px] text-[#686B78]">
                      Loading ledger...
                    </p>
                  ) : !walletData || walletData.ledger.length === 0 ? (
                    <p className="py-6 text-center text-[12px] text-[#686B78]">
                      No refund credit transactions yet.
                    </p>
                  ) : (
                    <div className="divide-y divide-[#EAECEF]">
                      {walletData.ledger.map((entry) => {
                        const signed = formatLedgerSignedAmount(
                          entry.entry_type,
                          entry.amount_paise,
                          formatINR
                        );
                        const presentation = formatLedgerEntryPresentation({
                          entryType: entry.entry_type,
                          note: entry.note,
                          idempotencyKey: entry.idempotency_key,
                          withdrawalStatus: entry.withdrawal_status,
                          payuRequestId: entry.payu_request_id,
                        });
                        return (
                          <div
                            key={entry.id}
                            className="flex items-center justify-between gap-3 py-3 text-[12px]"
                          >
                            <div className="min-w-0 space-y-0.5">
                              <div className="flex flex-wrap items-center gap-2">
                                <span
                                  className={`inline-flex rounded-md border px-1.5 py-0.5 text-[10px] font-bold ${
                                    presentation.tone === "amber"
                                      ? "border-amber-200 bg-amber-50 text-amber-800"
                                      : presentation.tone === "muted"
                                        ? "border-[#EAECEF] bg-[#F4F5F7] text-[#686B78]"
                                        : ledgerPillClass(entry.entry_type)
                                  }`}
                                >
                                  {presentation.label}
                                </span>
                                <span className="truncate font-semibold text-[#111827]">
                                  {presentation.displayNote}
                                </span>
                              </div>
                              <p className="text-[11px] text-[#686B78]">
                                {new Date(entry.created_at).toLocaleString()}
                              </p>
                            </div>
                            <div className="shrink-0 text-right tabular-nums">
                              <p
                                className={`font-extrabold ${
                                  signed.isDebit
                                    ? "text-[#686B78]"
                                    : "text-[#008F4C]"
                                }`}
                              >
                                {signed.text}
                              </p>
                              <p className="text-[11px] text-[#686B78]">
                                Bal: {formatINR(entry.balance_after_paise)}
                              </p>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                <WithdrawalRequestsPanel
                  mode="customer"
                  onMutated={() => {
                    void loadWallet();
                    void loadMe();
                  }}
                />
              </>
            )}
          </div>
        )}
      </main>

      {/* Sticky Floating Bottom Cart Bar */}
      {cartItemCount > 0 && !checkoutOpen && (
        <div className="fixed bottom-4 left-1/2 z-30 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 md:max-w-xl">
          <button
            type="button"
            onClick={openCheckout}
            className="flex w-full items-center justify-between rounded-2xl bg-[#00A859] px-5 py-3.5 text-white shadow-[0_8px_24px_rgba(0,168,89,0.28)] transition-colors hover:bg-[#008F4C]"
          >
            <div className="flex min-w-0 items-center gap-2 text-left">
              <ShoppingBag className="size-4 shrink-0" />
              <div className="min-w-0">
                <span className="block text-[14px] font-extrabold tabular-nums">
                  {cartItemCount} {cartItemCount === 1 ? "item" : "items"} |{" "}
                  {formatINR(cartSubtotalPaise)}
                </span>
                {cartRest?.name && (
                  <span className="block truncate text-[11px] font-semibold text-white/90">
                    {cartRest.name}
                  </span>
                )}
              </div>
            </div>
            <span className="shrink-0 text-[14px] font-extrabold tracking-tight">
              View Cart →
            </span>
          </button>
        </div>
      )}

      {/* Location Picker Sheet / Modal */}
      {locationSheetOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Select delivery location"
          onClick={(e) => {
            if (e.target === e.currentTarget) setLocationSheetOpen(false);
          }}
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 p-0 sm:items-center sm:p-4"
        >
          <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-t-2xl bg-white p-5 sm:rounded-2xl">
            <div className="flex items-center justify-between border-b border-[#EAECEF] pb-3">
              <h2 className="text-[16px] font-extrabold text-[#111827]">
                Select delivery location
              </h2>
              <button
                type="button"
                onClick={() => setLocationSheetOpen(false)}
                aria-label="Close location picker"
                className="rounded-full p-1.5 text-[#686B78] hover:bg-[#F4F5F7]"
              >
                <X className="size-4" />
              </button>
            </div>

            <div className="mt-4 space-y-4">
              {/* Saved Labeled Addresses */}
              {savedAddresses.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-[11px] font-bold tracking-wide text-[#686B78] uppercase">
                    Saved Addresses
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {savedAddresses.map((addr) => (
                      <div
                        key={addr.id}
                        className="inline-flex items-center overflow-hidden rounded-full border border-[#EAECEF] bg-[#F4F5F7]"
                      >
                        <button
                          type="button"
                          onClick={() => handleSelectSavedAddress(addr)}
                          className="touch-manipulation inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-bold text-[#111827] hover:bg-[#00A859]/10 hover:text-[#008F4C]"
                        >
                          {addr.tag === "Home" ? (
                            <Home className="size-3 text-[#00A859]" />
                          ) : addr.tag === "Work" ? (
                            <Briefcase className="size-3 text-[#00A859]" />
                          ) : (
                            <MapPin className="size-3 text-[#00A859]" />
                          )}
                          <span>{addr.tag}</span>
                          <span className="max-w-[110px] truncate font-medium text-[#686B78]">
                            · {addr.area_locality || addr.area}
                          </span>
                        </button>
                        <button
                          type="button"
                          aria-label={`Remove saved ${addr.tag} address`}
                          onClick={() => handleDeleteSavedAddress(addr.id)}
                          className="touch-manipulation pr-2 text-[#686B78] hover:text-[#D32F2F]"
                        >
                          <Trash2 className="size-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <DeliveryAddressForm
                value={addressDraft}
                mode="browsing"
                showTopSearch
                autoFocusSearch={locationSearchAutoFocus}
                onSuppressNextReverse={() => {
                  suppressNextReverseRef.current = true;
                  window.setTimeout(() => {
                    suppressNextReverseRef.current = false;
                  }, 650);
                }}
                onChange={(next, meta) => {
                  setAddressDraft(next);
                  setGpsError(null);
                  if (meta?.fromSuggestion) {
                    persistDraftLocation(next, next.location_source === "GPS");
                  }
                }}
                onUseGps={() => void handleDetectGps()}
                detectingGps={detectingGps}
                gpsError={gpsError}
                onPinDragEnd={(lat, lng) => void handlePinDragEnd(lat, lng)}
                onVerificationChange={setAddressVerification}
              />

              {canConfirmBrowsingLocation(addressDraft) &&
                addressDraft.lat !== null &&
                addressDraft.lng !== null &&
                isOutsidePilotZone(addressDraft.lat, addressDraft.lng) && (
                  <div className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] font-semibold text-amber-900">
                    <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-700" />
                    <span>
                      Your pinned location is outside the Vijayawada delivery
                      zone. You can still browse kitchens in Vijayawada.
                    </span>
                  </div>
                )}

              <button
                type="button"
                disabled={!canConfirmBrowsingLocation(addressDraft)}
                onClick={handleConfirmDraftLocation}
                className="touch-manipulation h-11 w-full rounded-xl bg-[#00A859] text-[13px] font-bold text-white transition-colors hover:bg-[#008F4C] disabled:opacity-50"
              >
                Confirm Delivery Location
              </button>

              {canConfirmBrowsingLocation(addressDraft) && (
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="font-bold text-[#686B78]">Save pin as:</span>
                  {(["Home", "Work", "Other"] as const).map((tag) => (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => handleSaveCurrentAsLabeled(tag)}
                      className="touch-manipulation inline-flex items-center gap-1 rounded-full border border-[#EAECEF] bg-white px-2.5 py-1 font-bold text-[#111827] hover:border-[#00A859] hover:text-[#008F4C]"
                    >
                      {tag === "Home" ? (
                        <Home className="size-3 text-[#00A859]" />
                      ) : tag === "Work" ? (
                        <Briefcase className="size-3 text-[#00A859]" />
                      ) : (
                        <MapPin className="size-3 text-[#00A859]" />
                      )}
                      <span>{tag}</span>
                    </button>
                  ))}
                </div>
              )}

              {/* Quick Pilot Zone Pin Shortcuts */}
              <div className="space-y-2 border-t border-[#EAECEF] pt-3">
                  <p className="text-[11px] font-bold tracking-wide text-[#686B78] uppercase">
                    Jump Map Pin to Vijayawada Area
                  </p>
                <div className="flex flex-wrap gap-2">
                  {PILOT_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => handleSelectPreset(preset)}
                      className="touch-manipulation inline-flex items-center gap-1.5 rounded-full border border-[#EAECEF] bg-white px-3 py-1.5 text-[12px] font-bold text-[#111827] hover:bg-[#F4F5F7]"
                    >
                      <MapPin className="size-3.5 text-[#00A859]" />
                      <span>{preset.label}</span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Checkout Drawer/Modal */}
      {checkoutOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Your Cart and Checkout"
          onClick={(e) => {
            if (e.target === e.currentTarget && !placingOrder) {
              setCheckoutOpen(false);
            }
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
        >
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-5">
            <div className="flex items-center justify-between border-b border-[#EAECEF] pb-3">
              <h2 className="text-[18px] font-extrabold text-[#111827]">
                Your Cart &amp; Checkout
              </h2>
              <button
                type="button"
                onClick={() => setCheckoutOpen(false)}
                aria-label="Close checkout"
                className="rounded-full p-1.5 text-[#686B78] hover:bg-[#F4F5F7]"
              >
                <X className="size-4" />
              </button>
            </div>

            {cartItems.length === 0 ? (
              <p className="py-10 text-center text-[13px] text-[#686B78]">
                Your cart is empty. Add dishes to continue.
              </p>
            ) : (
              <div className="mt-4 space-y-4">
                <div>
                  <p className="text-[13px] font-extrabold text-[#111827]">
                    {cartRest?.name}
                  </p>
                  <div className="mt-2 divide-y divide-[#EAECEF] rounded-xl border border-[#EAECEF] px-3">
                    {cartItems.map((item) => (
                      <div
                        key={item.menu_item_id}
                        className="flex items-center justify-between gap-2 py-2.5 text-[13px]"
                      >
                        <span className="truncate font-semibold text-[#111827]">
                          {item.name}
                        </span>
                        <div className="flex shrink-0 items-center gap-2.5">
                          <div className="flex items-center gap-1 rounded-lg border border-[#EAECEF] bg-[#F4F5F7] px-1 py-0.5">
                            <button
                              type="button"
                              onClick={() =>
                                updateCartQty(item.menu_item_id, -1)
                              }
                              aria-label={`Remove one ${item.name}`}
                              className="rounded p-1 text-[#00A859] hover:bg-white"
                            >
                              <Minus className="size-3 stroke-[2.5]" />
                            </button>
                            <span className="w-4 text-center text-[12px] font-extrabold text-[#00A859] tabular-nums">
                              {item.qty}
                            </span>
                            <button
                              type="button"
                              disabled={item.qty >= 50}
                              onClick={() =>
                                updateCartQty(item.menu_item_id, 1)
                              }
                              aria-label={`Add one more ${item.name}`}
                              className="rounded p-1 text-[#00A859] hover:bg-white disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              <Plus className="size-3 stroke-[2.5]" />
                            </button>
                          </div>
                          <span className="w-16 text-right font-extrabold text-[#111827] tabular-nums">
                            {formatINR(item.dine_in_price_paise * item.qty)}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="space-y-2.5 rounded-2xl border border-[#EAECEF] bg-[#F4F5F7]/60 p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[12px] font-extrabold text-[#111827]">
                      Exact Doorstep Delivery Address
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {PILOT_PRESETS.map((preset) => (
                        <button
                          key={preset.label}
                          type="button"
                          onClick={() => handleSelectPreset(preset)}
                          className="rounded-full border border-[#EAECEF] bg-white px-2 py-0.5 text-[10px] font-bold text-[#111827] hover:bg-[#F4F5F7]"
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  {savedAddresses.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {savedAddresses.map((addr) => (
                        <button
                          key={addr.id}
                          type="button"
                          onClick={() => handleSelectSavedAddress(addr)}
                          className="touch-manipulation inline-flex items-center gap-1 rounded-full border border-[#EAECEF] bg-white px-2.5 py-1 text-[11px] font-bold text-[#111827] hover:border-[#00A859] hover:text-[#008F4C]"
                        >
                          {addr.tag === "Home" ? (
                            <Home className="size-3 text-[#00A859]" />
                          ) : addr.tag === "Work" ? (
                            <Briefcase className="size-3 text-[#00A859]" />
                          ) : (
                            <MapPin className="size-3 text-[#00A859]" />
                          )}
                          <span>{addr.tag}</span>
                        </button>
                      ))}
                    </div>
                  )}
                  <DeliveryAddressForm
                    value={addressDraft}
                    mode="checkout"
                    showTopSearch
                    onSuppressNextReverse={() => {
                      suppressNextReverseRef.current = true;
                      window.setTimeout(() => {
                        suppressNextReverseRef.current = false;
                      }, 650);
                    }}
                    onChange={(next, meta) => {
                      setAddressDraft(next);
                      setGpsError(null);
                      scheduleCheckoutDraftPersist(next, Boolean(meta?.fromSuggestion));
                    }}
                    onUseGps={() => void handleDetectGps()}
                    detectingGps={detectingGps}
                    gpsError={gpsError}
                    onPinDragEnd={(lat, lng) => void handlePinDragEnd(lat, lng)}
                    onVerificationChange={setAddressVerification}
                    compactMap
                  />
                  {canConfirmBrowsingLocation(addressDraft) && (
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span className="font-bold text-[#686B78]">Save as:</span>
                      {(["Home", "Work", "Other"] as const).map((tag) => (
                        <button
                          key={tag}
                          type="button"
                          onClick={() => handleSaveCurrentAsLabeled(tag)}
                          className="touch-manipulation inline-flex items-center gap-1 rounded-full border border-[#EAECEF] bg-white px-2 py-0.5 font-bold text-[#111827] hover:border-[#00A859] hover:text-[#008F4C]"
                        >
                          <span>{tag}</span>
                        </button>
                      ))}
                    </div>
                  )}
                  {activeDeliveryLat !== null &&
                    activeDeliveryLng !== null &&
                    !isNullIsland(activeDeliveryLat, activeDeliveryLng) &&
                    isOutsidePilotZone(activeDeliveryLat, activeDeliveryLng) && (
                      <div className="rounded-xl border border-[#D32F2F]/20 bg-[#D32F2F]/5 px-3 py-2 text-[11px] font-medium text-[#D32F2F]">
                        Your pinned location is outside the Vijayawada delivery
                        zone.
                      </div>
                    )}
                </div>

                {!me ? (
                  <div className="space-y-3 rounded-xl border border-[#EAECEF] bg-[#F4F5F7] p-4 text-center">
                    <p className="text-[13px] text-[#686B78]">
                      Sign in with Google to get your server-locked quote and
                      place this order.
                    </p>
                    <Link
                      href="/login?next=/app"
                      className="inline-flex h-10 items-center rounded-xl bg-[#00A859] px-5 text-[13px] font-bold text-white hover:bg-[#008F4C]"
                    >
                      Sign In to Place Order
                    </Link>
                  </div>
                ) : (
                  <>
                    <div className="space-y-2 rounded-xl border border-[#EAECEF] bg-[#F4F5F7] p-3.5 text-[13px]">
                      {!shouldRenderCheckoutBillSummary(
                        activeDeliveryLat,
                        activeDeliveryLng
                      ) ? (
                        <p className="text-[#686B78]">
                          Choose a delivery location above to see your exact
                          bill summary.
                        </p>
                      ) : quoteLoading ? (
                        <p className="flex items-center gap-2 text-[#686B78]">
                          <Loader2 className="size-3.5 animate-spin text-[#00A859]" />
                          Computing bill summary...
                        </p>
                      ) : quote ? (
                        <>
                          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EAECEF] pb-2 text-[11px] font-semibold text-[#686B78]">
                            <span>
                              Distance:{" "}
                              <strong className="text-[#111827] tabular-nums">
                                {quote.distance_meters < 1000
                                  ? `${Math.round(quote.distance_meters)} m`
                                  : `${(quote.distance_meters / 1000).toFixed(1)} km`}
                              </strong>
                            </span>
                            <span>
                              Est. Delivery:{" "}
                              <strong className="text-[#008F4C] tabular-nums">
                                {quote.estimated_mins} mins
                              </strong>
                            </span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-[#686B78]">Items Total</span>
                            <span className="font-bold text-[#111827] tabular-nums">
                              {formatINR(quote.food_subtotal_paise)}
                            </span>
                          </div>
                          <div className="space-y-0.5">
                            <div className="flex justify-between">
                              <span className="text-[#686B78]">Delivery Fee</span>
                              <span className="font-bold text-[#111827] tabular-nums">
                                {formatINR(quote.delivery_fee_paise)}
                              </span>
                            </div>
                            <p className="text-[11px] font-medium text-[#686B78]">
                              ₹30 up to 7 km &bull; ₹70 beyond 7 km (+5% GST)
                            </p>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-[#686B78]">Platform Fee</span>
                            <span className="font-bold text-[#00A859] tabular-nums">
                              {formatINR(quote.platform_fee_paise)}
                            </span>
                          </div>
                          {/* Delivery Partner Tip Selector (0% cut, zero extra tax) */}
                          <div className="space-y-2 border-t border-[#EAECEF] pt-2.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[12px] font-bold text-[#111827]">
                                Delivery Partner Tip (100% goes to rider)
                              </span>
                              {tipPaise > 0 && (
                                <span className="text-[12px] font-extrabold text-[#008F4C] tabular-nums">
                                  {formatINR(tipPaise)}
                                </span>
                              )}
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              {[0, 1000, 2000, 3000, 5000].map((preset) => {
                                const active = !customTipOpen && tipPaise === preset;
                                return (
                                  <button
                                    key={preset}
                                    type="button"
                                    onClick={() => {
                                      setCustomTipOpen(false);
                                      setCustomTipRupees("");
                                      setTipPaise(preset);
                                    }}
                                    className={`h-8 rounded-full border px-3 text-[11px] font-bold transition-colors ${
                                      active
                                        ? "border-[#00A859] bg-[#00A859] text-white"
                                        : "border-[#EAECEF] bg-white text-[#111827] hover:border-[#00A859]/50"
                                    }`}
                                  >
                                    {preset === 0 ? "No tip" : `₹${preset / 100}`}
                                  </button>
                                );
                              })}
                              <button
                                type="button"
                                onClick={() => setCustomTipOpen(true)}
                                className={`h-8 rounded-full border px-3 text-[11px] font-bold transition-colors ${
                                  customTipOpen
                                    ? "border-[#00A859] bg-[#00A859] text-white"
                                    : "border-[#EAECEF] bg-white text-[#111827] hover:border-[#00A859]/50"
                                }`}
                              >
                                Custom
                              </button>
                            </div>
                            {customTipOpen && (
                              <div className="flex items-center gap-2">
                                <input
                                  type="number"
                                  min={1}
                                  max={500}
                                  step={1}
                                  value={customTipRupees}
                                  onChange={(e) => {
                                    const raw = e.target.value;
                                    setCustomTipRupees(raw);
                                    const n = Number(raw);
                                    if (!raw.trim()) {
                                      setTipPaise(0);
                                    } else if (Number.isInteger(n) && n >= 1 && n <= 500) {
                                      setTipPaise(n * 100);
                                    }
                                  }}
                                  placeholder="₹1 – ₹500"
                                  aria-label="Custom tip in rupees"
                                  className="h-9 w-32 rounded-lg border border-[#EAECEF] bg-white px-2.5 text-[12px] font-semibold text-[#111827] tabular-nums focus:border-[#00A859] focus:outline-none"
                                />
                                <span className="text-[11px] text-[#686B78]">
                                  0% platform cut · No extra GST
                                </span>
                              </div>
                            )}
                          </div>
                          <div className="flex justify-between border-t border-[#EAECEF] pt-2 text-[15px] font-extrabold text-[#111827]">
                            <span>Grand Total</span>
                            <span className="tabular-nums">
                              {formatINR(quote.total_paise)}
                            </span>
                          </div>
                          <p className="text-[11px] text-[#686B78]">
                            All prices inclusive of applicable taxes.
                          </p>

                          {showCreditToggle && (
                            <label className="mt-2 flex cursor-pointer items-center justify-between rounded-xl border border-[#EAECEF] bg-white p-2.5 text-[12px]">
                              <span className="flex items-center gap-2 font-bold text-[#111827] tabular-nums">
                                <input
                                  type="checkbox"
                                  checked={useWallet}
                                  onChange={(e) =>
                                    setUseWallet(e.target.checked)
                                  }
                                  className="accent-[#00A859]"
                                />
                                Apply Refund Credits (
                                {formatINR(availableWalletPaise)})
                              </span>
                              <span className="font-extrabold text-[#00A859] tabular-nums">
                                -{formatINR(walletAppliedPaise)}
                              </span>
                            </label>
                          )}

                          <div className="flex justify-between text-[12px] font-bold text-[#111827]">
                            <span>Payable via UPI / Card</span>
                            <span className="tabular-nums">
                              {formatINR(remainingUpiPaise)}
                            </span>
                          </div>
                        </>
                      ) : null}
                    </div>

                    {quoteError && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#D32F2F]/25 bg-[#D32F2F]/5 p-3 text-[12px] font-medium text-[#D32F2F]">
                        <span className="min-w-0 flex-1">{quoteError}</span>
                        {cartItems.length > 0 &&
                          activeDeliveryLat !== null &&
                          activeDeliveryLng !== null && (
                            <button
                              type="button"
                              onClick={() => setQuoteRetryNonce((n) => n + 1)}
                              className="shrink-0 rounded-lg border border-[#D32F2F]/35 bg-white px-2.5 py-1 text-[11px] font-bold text-[#D32F2F] hover:bg-[#D32F2F]/10"
                            >
                              Retry Quote
                            </button>
                          )}
                      </div>
                    )}

                    {paymentError && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#D32F2F]/25 bg-[#D32F2F]/5 p-3 text-[12px] font-medium text-[#D32F2F]">
                        <span className="min-w-0 flex-1">{paymentError}</span>
                        {pendingPayuBoltRetry && (
                          <button
                            type="button"
                            disabled={payuRetrying}
                            onClick={() => void handleRetryPayuModal()}
                            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[#D32F2F]/35 bg-white px-2.5 py-1 text-[11px] font-bold text-[#D32F2F] hover:bg-[#D32F2F]/10 disabled:opacity-60"
                          >
                            {payuRetrying ? (
                              <>
                                <Loader2 className="size-3 animate-spin" />
                                Retrying...
                              </>
                            ) : (
                              "Retry PayU Modal"
                            )}
                          </button>
                        )}
                      </div>
                    )}

                    {checkoutNotice && (
                      <div className="rounded-xl border border-[#EAECEF] bg-[#F4F5F7] p-3 text-[12px] text-[#111827]">
                        {checkoutNotice}
                      </div>
                    )}

                    {payuFallbackUrl && (
                      <a
                        href={payuFallbackUrl}
                        className="flex h-10 w-full items-center justify-center rounded-xl border border-[#00A859] bg-white text-[12px] font-bold text-[#008F4C] transition-colors hover:bg-[#00A859]/5"
                      >
                        Open Hosted PayU Checkout Page →
                      </a>
                    )}

                    {orderingHours && !orderingHours.ordering_open && (
                      <div className="rounded-xl border border-[#D32F2F]/25 bg-[#D32F2F]/5 p-3 text-[12px] font-semibold text-[#D32F2F]">
                        {orderingHours.reason ??
                          "New checkouts are paused 30 minutes before support closes."}
                      </div>
                    )}

                    {me.user.phone_verified === false && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#25D366]/35 bg-[#25D366]/8 p-3">
                        <div className="flex items-start gap-2 text-[12px]">
                          <MessageCircle className="mt-0.5 size-4 shrink-0 text-[#128C7E]" />
                          <div>
                            <p className="font-bold text-[#111827]">
                              Verify your phone on WhatsApp
                            </p>
                            <p className="text-[11px] font-medium text-[#686B78]">
                              Free 1-tap verification required before checkout.
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setPhoneVerifyReason("checkout");
                            setPhoneVerifyOpen(true);
                          }}
                          className="h-8 rounded-lg bg-[#25D366] px-3 text-[11px] font-extrabold text-white hover:bg-[#1EBE5D]"
                        >
                          Verify Free
                        </button>
                      </div>
                    )}

                    <button
                      type="button"
                      disabled={
                        placingOrder ||
                        quoteLoading ||
                        !quote ||
                        isCheckoutAddressBlocked ||
                        Boolean(orderingHours && !orderingHours.ordering_open)
                      }
                      onClick={() => void handlePlaceOrder()}
                      className="flex h-12 w-full items-center justify-center rounded-xl bg-[#00A859] text-[14px] font-extrabold text-white tabular-nums transition-colors hover:bg-[#008F4C] disabled:opacity-50"
                    >
                      {placingOrder ? (
                        <>
                          <Loader2 className="mr-2 size-4 animate-spin" />
                          Placing Order...
                        </>
                      ) : activeDeliveryLat === null ||
                        activeDeliveryLng === null ||
                        isNullIsland(activeDeliveryLat, activeDeliveryLng) ? (
                        "Pin Delivery Location to Continue"
                      ) : !addressValidationResult.valid ? (
                        "Enter Doorstep Details to Continue"
                      ) : shouldUseWallet &&
                        remainingUpiPaise === 0 &&
                        quote ? (
                        `Pay ${formatINR(quote.total_paise)} with Refund Credits`
                      ) : (
                        `Place Order & Pay ${formatINR(
                          quote ? remainingUpiPaise : cartSubtotalPaise
                        )}`
                      )}
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* In-Place PayU Payment Verification Overlay */}
      {payuVerifying && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Verifying payment"
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/55 p-4"
        >
          <div className="w-full max-w-xs space-y-3 rounded-2xl bg-white p-6 text-center shadow-lg">
            <Loader2 className="mx-auto size-8 animate-spin text-[#00A859]" />
            <h3 className="text-[15px] font-extrabold text-[#111827]">
              Verifying payment...
            </h3>
            <p className="text-[12px] text-[#686B78]">
              Confirming securely with PayU India. Please don&apos;t close this window.
            </p>
          </div>
        </div>
      )}

      {/* Mock UPI Checkout Modal */}
      {mockPayModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4">
          <div className="w-full max-w-sm space-y-4 rounded-2xl bg-white p-6 text-center">
            <h3 className="text-[16px] font-extrabold text-[#111827]">
              Mock UPI Order Checkout
            </h3>
            <p className="font-mono text-[12px] text-[#686B78]">
              Order {mockPayModal.orderCode}
            </p>
            <p className="text-3xl font-extrabold text-[#00A859] tabular-nums">
              {formatINR(mockPayModal.upiPayablePaise)}
            </p>
            <div className="space-y-2">
              <button
                type="button"
                disabled={mockPayBusy}
                onClick={() => void handleMockPayment("SUCCESS")}
                className="h-11 w-full rounded-xl bg-[#00A859] text-[13px] font-bold text-white hover:bg-[#008F4C] disabled:opacity-50"
              >
                Simulate UPI Success
              </button>
              <button
                type="button"
                disabled={mockPayBusy}
                onClick={() => void handleMockPayment("FAILED")}
                className="h-11 w-full rounded-xl border border-[#D32F2F]/35 bg-white text-[13px] font-bold text-[#D32F2F] hover:bg-[#D32F2F]/5 disabled:opacity-50"
              >
                Simulate UPI Failed
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Live Order Tracking Modal */}
      {trackingOrderId && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Live Order Tracking"
          onClick={(e) => {
            if (e.target === e.currentTarget && !cancelling) {
              setTrackingOrderId(null);
              setTrackingDetail(null);
              setTrackingError(null);
              setCancelConfirmOpen(false);
              setCancelError(null);
              setInvoiceOpen(false);
            }
          }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 print:hidden"
        >
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-5">
            <div className="flex items-center justify-between border-b border-[#EAECEF] pb-3">
              <h2 className="text-[16px] font-extrabold text-[#111827]">
                Live Order Tracking
              </h2>
              <button
                type="button"
                onClick={() => {
                  setTrackingOrderId(null);
                  setTrackingDetail(null);
                  setTrackingError(null);
                  setCancelConfirmOpen(false);
                  setCancelError(null);
                  setInvoiceOpen(false);
                }}
                aria-label="Close tracking"
                className="rounded-full p-1.5 text-[#686B78] hover:bg-[#F4F5F7]"
              >
                <X className="size-4" />
              </button>
            </div>

            {trackingError && !trackingDetail ? (
              <div className="space-y-3 py-8 text-center">
                <div className="mx-auto flex size-10 items-center justify-center rounded-full bg-[#D32F2F]/10 text-[#D32F2F]">
                  <AlertTriangle className="size-5" />
                </div>
                <p className="text-[13px] font-semibold text-[#D32F2F]">
                  {trackingError}
                </p>
                <button
                  type="button"
                  onClick={() => void loadOrderDetail(trackingOrderId)}
                  className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#00A859] px-4 text-[12px] font-bold text-white hover:bg-[#008F4C]"
                >
                  <RefreshCw className="size-3.5" />
                  <span>Retry</span>
                </button>
              </div>
            ) : trackingLoading || !trackingDetail ? (
              (() => {
                const cachedSummary = orders.find(
                  (o) => o.id === trackingOrderId
                );
                if (!cachedSummary) {
                  return (
                    <p className="flex items-center justify-center gap-2 py-10 text-center text-[13px] text-[#686B78]">
                      <Loader2 className="size-4 animate-spin text-[#00A859]" />
                      <span>Loading live order status...</span>
                    </p>
                  );
                }
                return (
                  <div className="mt-4 space-y-4">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <p className="font-mono text-[14px] font-bold text-[#111827]">
                          {cachedSummary.order_code}
                        </p>
                        <p className="text-[12px] text-[#686B78]">
                          {cachedSummary.restaurant?.name ?? "Restaurant"}
                        </p>
                      </div>
                      <span
                        className={`inline-flex rounded-md border px-2 py-0.5 text-[11px] font-bold ${statusPillClass(
                          cachedSummary.status
                        )}`}
                      >
                        {formatOrderStatusLabel(cachedSummary.status)}
                      </span>
                    </div>
                    <div className="h-[200px] w-full animate-pulse rounded-2xl border border-[#EAECEF] bg-[#F4F5F7]" />
                    <div className="space-y-2 rounded-2xl border border-[#EAECEF] bg-[#F9FAFB] p-3">
                      <div className="flex items-center justify-between text-[12px]">
                        <span className="font-medium text-[#686B78]">
                          {cachedSummary.item_count} item
                          {cachedSummary.item_count === 1 ? "" : "s"}
                        </span>
                        <span className="font-extrabold text-[#111827] tabular-nums">
                          {formatINR(cachedSummary.total_paise)}
                        </span>
                      </div>
                      <p className="truncate text-[11px] text-[#686B78]">
                        {cachedSummary.delivery_address}
                      </p>
                    </div>
                    <div className="flex items-center justify-center gap-2 py-1 text-[11px] font-semibold text-[#686B78]">
                      <Loader2 className="size-3.5 animate-spin text-[#00A859]" />
                      <span>Syncing live tracking details...</span>
                    </div>
                  </div>
                );
              })()
            ) : (
              <div className="mt-4 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="font-mono text-[14px] font-bold text-[#111827]">
                      {trackingDetail.order.order_code}
                    </p>
                    <p className="text-[12px] text-[#686B78]">
                      {trackingDetail.restaurant?.name ?? "Restaurant"}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-end gap-1.5">
                    {trackingDetail.order.merchant_ready_at &&
                      (trackingDetail.order.status === "CONFIRMED" ||
                        trackingDetail.order.status === "DRIVER_ASSIGNED" ||
                        trackingDetail.order.status ===
                          "DRIVER_AT_RESTAURANT") && (
                        <span className="inline-flex items-center gap-1 rounded-md border border-[#1BA672]/30 bg-[#1BA672]/10 px-2 py-0.5 text-[11px] font-bold text-[#1BA672]">
                          <CheckCircle2 className="size-3" />
                          Food Ready for Pickup
                        </span>
                      )}
                    <span
                      className={`inline-flex rounded-md border px-2 py-0.5 text-[11px] font-bold ${statusPillClass(
                        trackingDetail.order.status
                      )}`}
                    >
                      {formatOrderStatusLabel(trackingDetail.order.status)}
                    </span>
                  </div>
                </div>

                {!liveOrderIsTerminal &&
                  typeof trackingDetail.restaurant?.lat === "number" &&
                  typeof trackingDetail.restaurant?.lng === "number" && (
                    <LiveOrderMap
                      orderStatus={trackingDetail.order.status}
                      driverAssigned={Boolean(trackingDetail.order.driver_id)}
                      driverArrivedAt={
                        trackingDetail.order.driver_arrived_at ?? null
                      }
                      restaurant={{
                        name: trackingDetail.restaurant.name,
                        lat: trackingDetail.restaurant.lat,
                        lng: trackingDetail.restaurant.lng,
                      }}
                      customer={{
                        address: trackingDetail.order.delivery_address,
                        lat: trackingDetail.order.delivery_lat,
                        lng: trackingDetail.order.delivery_lng,
                      }}
                      driverLocation={trackingDetail.driver_location ?? null}
                    />
                  )}

                {/* Instant Driver Arrival Highlight Banner */}
                {trackingDetail.order.driver_arrived_at &&
                  trackingDetail.order.status === "OUT_FOR_DELIVERY" && (
                    <div
                      className={`flex items-center gap-3 rounded-2xl border border-[#00A859] bg-[#00A859]/10 p-3.5 text-[#0F8A65] ${
                        arrivalHighlightOrderId === trackingDetail.order.id
                          ? "ring-2 ring-[#00A859]/40"
                          : ""
                      }`}
                    >
                      <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-[#00A859] text-white">
                        <BellRing className="size-4 animate-bounce" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="text-[14px] font-extrabold text-[#111827]">
                          Rider has arrived!
                        </p>
                        <p className="text-[12px] font-semibold text-[#0F8A65]">
                          {trackingDetail.order.otp_unlocked_at &&
                          trackingDetail.order.delivery_otp
                            ? `Share ${trackingDetail.order.otp_type ?? "Delivery"} OTP: ${trackingDetail.order.delivery_otp}`
                            : "Inspect your items below to unlock your 4-digit OTP."}
                        </p>
                      </div>
                    </div>
                  )}

                {/* Photo 1: Pickup + Bill Preview Button */}
                {trackingDetail.order.pickup_bill_photo_url && (
                  <button
                    type="button"
                    onClick={() => setPackedPhotoOpen(true)}
                    className="flex w-full items-center justify-between gap-3 rounded-2xl border border-[#00A859]/30 bg-[#00A859]/5 px-4 py-3 text-left transition-colors hover:bg-[#00A859]/10"
                  >
                    <div className="flex items-center gap-3">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={trackingDetail.order.pickup_bill_photo_url}
                        alt="Packed order with bill"
                        className="size-12 rounded-xl border border-[#EAECEF] object-cover"
                      />
                      <div>
                        <p className="text-[13px] font-extrabold text-[#111827]">
                          Order Picked Up — View Packed Order
                        </p>
                        <p className="text-[11px] font-medium text-[#008F4C]">
                          Tap to view closed containers + printed restaurant bill
                        </p>
                      </div>
                    </div>
                  </button>
                )}

                {/* Privacy-Gated Call Rider Card */}
                {(() => {
                  const riderTelHref = sanitizeTelHref(
                    trackingDetail.order.driver_phone
                  );
                  if (!riderTelHref) return null;
                  return (
                    <div className="flex items-center justify-between gap-3 rounded-2xl border border-[#EAECEF] bg-[#F4F5F7] px-4 py-3">
                      <div className="min-w-0">
                        <p className="text-[11px] font-bold tracking-wide text-[#686B78] uppercase">
                          Delivery Partner
                        </p>
                        <p className="truncate text-[14px] font-extrabold text-[#111827]">
                          {trackingDetail.order.driver_name ??
                            "Food Direct Rider"}
                        </p>
                      </div>
                      <a
                        href={riderTelHref}
                        className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl bg-[#111827] px-4 text-[12px] font-bold text-white transition-colors hover:bg-[#111827]/90"
                      >
                        <Phone className="size-3.5" />
                        <span>Call Rider</span>
                      </a>
                    </div>
                  );
                })()}

                {notifPermission === "default" && !liveOrderIsTerminal && (
                  <button
                    type="button"
                    onClick={() => void handleEnableArrivalAlerts()}
                    className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-[#00A859]/40 bg-[#00A859]/5 py-2 text-[11px] font-bold text-[#008F4C] hover:bg-[#00A859]/10"
                  >
                    <BellRing className="size-3.5" />
                    <span>Enable browser arrival alerts &amp; chime</span>
                  </button>
                )}

                {/* Doorstep Verification Gate (Single-Tick OTP Unlock + 4 Paths) */}
                {trackingDetail.order.status === "OUT_FOR_DELIVERY" &&
                  (() => {
                    const totalItemsCount = trackingDetail.items.reduce(
                      (acc, it) => acc + it.qty,
                      0
                    );
                    const hasHandoverPhoto = Boolean(
                      trackingDetail.order.handover_photo_url
                    );
                    const isUnlocked =
                      Boolean(trackingDetail.order.otp_unlocked_at) &&
                      Boolean(trackingDetail.order.delivery_otp);
                    const isDisputePending =
                      trackingDetail.order.handover_mode ===
                        "DOORSTEP_ISSUE_OTP" &&
                      !trackingDetail.order.otp_unlocked_at;
                    const isGateDrop =
                      trackingDetail.order.handover_mode === "GATE_DROP_WAIVED";

                    if (isUnlocked) {
                      return (
                        <div className="rounded-2xl bg-[#00A859] p-4 text-center text-white">
                          <div className="flex items-center justify-center gap-1.5 text-[12px] font-bold text-white/90">
                            <KeyRound className="size-4" />
                            <span>
                              4-Digit{" "}
                              {trackingDetail.order.otp_type === "RETURN"
                                ? "Return"
                                : trackingDetail.order.otp_type === "ISSUE"
                                  ? "Issue"
                                  : "Delivery"}{" "}
                              OTP
                            </span>
                          </div>
                          <p className="mt-1 font-mono text-3xl font-extrabold tracking-[0.4em] tabular-nums">
                            {trackingDetail.order.delivery_otp}
                          </p>
                          <p className="mt-1 text-[11px] text-white/90">
                            Share this OTP with your rider at your doorstep to
                            close the trip.
                          </p>
                        </div>
                      );
                    }

                    if (isGateDrop) {
                      return (
                        <div className="rounded-2xl border border-[#00A859]/30 bg-[#00A859]/10 p-4 text-center text-[12px] font-bold text-[#0F8A65]">
                          Gate drop confirmed (OTP waived). Rider will leave the
                          sealed bag at your gate with the GPS-locked photo.
                        </div>
                      );
                    }

                    if (isDisputePending) {
                      return (
                        <div className="space-y-2 rounded-2xl border border-[#D32F2F]/30 bg-[#D32F2F]/5 p-4 text-[12px]">
                          <p className="font-extrabold text-[#D32F2F]">
                            Issue Reported — Waiting for Driver Open-Bag Photo
                          </p>
                          <p className="text-[#111827]">
                            Your rider has been prompted to take 1 photo of the
                            opened bag &amp; bill. Your Issue/Return OTP will
                            unlock here immediately after upload.
                          </p>
                          <p className="font-mono text-lg font-extrabold tracking-[0.35em] text-[#686B78]">
                            ● ● ● ●
                          </p>
                        </div>
                      );
                    }

                    return (
                      <div className="space-y-3 rounded-2xl border-2 border-[#00A859]/40 bg-[#F9FAFB] p-4">
                        <div className="flex items-center justify-between gap-2">
                          <p className="text-[13px] font-extrabold text-[#111827]">
                            Doorstep Verification Gate
                          </p>
                          <span className="rounded-full bg-[#111827] px-2 py-0.5 text-[10px] font-bold text-white">
                            {totalItemsCount} items
                          </span>
                        </div>

                        {trackingDetail.order.handover_photo_url && (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={trackingDetail.order.handover_photo_url}
                            alt="Doorstep handover bag"
                            className="h-32 w-full rounded-xl border border-[#EAECEF] object-cover"
                          />
                        )}

                        <div className="rounded-xl border border-[#EAECEF] bg-white p-2.5 text-[12px]">
                          {trackingDetail.items.map((item) => (
                            <div
                              key={item.id}
                              className="flex items-center justify-between py-0.5"
                            >
                              <span className="font-medium text-[#111827]">
                                {item.item_name_snapshot}
                              </span>
                              <span className="font-bold text-[#111827] tabular-nums">
                                × {item.qty}
                              </span>
                            </div>
                          ))}
                        </div>

                        <label
                          className={`flex items-start gap-2.5 rounded-xl border p-3 text-[12px] font-bold ${
                            hasHandoverPhoto
                              ? "cursor-pointer border-[#00A859] bg-white text-[#111827]"
                              : "cursor-not-allowed border-[#EAECEF] bg-[#F4F5F7] text-[#686B78]"
                          }`}
                        >
                          <input
                            type="checkbox"
                            disabled={!hasHandoverPhoto || handoverBusy}
                            checked={false}
                            onChange={(e) => {
                              if (e.target.checked) {
                                void handleConfirmAllItems(
                                  trackingDetail.order.id
                                );
                              }
                            }}
                            className="mt-0.5 size-4 accent-[#00A859]"
                          />
                          <span>
                            I have checked and received all {totalItemsCount}{" "}
                            items in good condition.
                          </span>
                        </label>

                        <div className="rounded-xl border border-dashed border-[#EAECEF] bg-white p-3 text-center">
                          <p className="text-[11px] font-bold text-[#686B78]">
                            Delivery OTP
                          </p>
                          <p className="mt-0.5 font-mono text-xl font-extrabold tracking-[0.4em] text-[#111827]">
                            ● ● ● ●
                          </p>
                          <p className="mt-0.5 text-[10px] text-[#686B78]">
                            {hasHandoverPhoto
                              ? "Tick the box above to reveal"
                              : "Available once rider uploads doorstep handover photo"}
                          </p>
                        </div>

                        {handoverError && (
                          <p className="text-[11px] font-semibold text-[#D32F2F]">
                            {handoverError}
                          </p>
                        )}

                        {hasHandoverPhoto && (
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            <button
                              type="button"
                              disabled={handoverBusy}
                              onClick={() => {
                                setHandoverError(null);
                                setIssueSelectedIds(
                                  trackingDetail.items.map((it) => it.id)
                                );
                                setIssueModalOpen(true);
                              }}
                              className="h-10 rounded-xl border border-[#D32F2F]/40 bg-white text-[12px] font-bold text-[#D32F2F] hover:bg-[#D32F2F]/5"
                            >
                              Item Missing / Damaged
                            </button>
                            <button
                              type="button"
                              disabled={handoverBusy}
                              onClick={() => {
                                setHandoverError(null);
                                setGateDropModalOpen(true);
                              }}
                              className="h-10 rounded-xl border border-[#EAECEF] bg-white text-[12px] font-bold text-[#111827] hover:bg-[#F4F5F7]"
                            >
                              Skip Check &amp; Leave at Gate
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })()}

                {trackingDetail.order.status.startsWith("CANCELLED") ? (
                  <div className="rounded-xl border border-[#D32F2F]/25 bg-[#D32F2F]/5 p-3 text-[12px] text-[#D32F2F]">
                    <div className="flex items-center gap-1.5 font-bold">
                      <XCircle className="size-4" />
                      <span>Order Cancelled</span>
                    </div>
                    <p className="mt-1">
                      {formatCancelStageLabel(trackingDetail.order.cancel_stage)}
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {PROGRESS_STEPS.map((step, i) => {
                      const state = getStepState(trackingDetail.order.status);
                      const done = i < state.completed;
                      const active = i === state.active;
                      return (
                        <div
                          key={step.key}
                          className="flex items-center gap-2.5 text-[12px]"
                        >
                          <span
                            className={`flex size-5 items-center justify-center rounded-full ${
                              done
                                ? "bg-[#00A859] text-white"
                                : active
                                  ? "bg-[#111827] text-white"
                                  : "bg-[#F4F5F7] text-[#686B78]"
                            }`}
                          >
                            {done ? (
                              <CheckCircle2 className="size-3.5" />
                            ) : active ? (
                              <Clock className="size-3" />
                            ) : (
                              i + 1
                            )}
                          </span>
                          <span
                            className={
                              done || active
                                ? "font-bold text-[#111827]"
                                : "text-[#686B78]"
                            }
                          >
                            {step.label}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}

                <div className="space-y-1 rounded-xl border border-[#EAECEF] bg-[#F4F5F7] p-3 text-[12px]">
                  {trackingDetail.items.map((item) => (
                    <div key={item.id} className="flex justify-between py-0.5">
                      <span className="text-[#111827]">
                        {item.qty} × {item.item_name_snapshot}
                      </span>
                      <span className="font-bold text-[#111827] tabular-nums">
                        {formatINR(item.unit_price_paise * item.qty)}
                      </span>
                    </div>
                  ))}
                  <div className="mt-2 space-y-1 border-t border-[#EAECEF] pt-2">
                    <div className="flex justify-between text-[#686B78]">
                      <span>Items Total</span>
                      <span className="font-semibold tabular-nums">
                        {formatINR(trackingDetail.order.food_subtotal_paise)}
                      </span>
                    </div>
                    <div className="flex justify-between text-[#686B78]">
                      <span>Delivery Fee</span>
                      <span className="font-semibold tabular-nums">
                        {formatINR(trackingDetail.order.delivery_fee_paise)}
                      </span>
                    </div>
                    <div className="flex justify-between text-[#686B78]">
                      <span>Platform Fee</span>
                      <span className="font-semibold text-[#00A859] tabular-nums">
                        {formatINR(trackingDetail.order.platform_fee_paise)}
                      </span>
                    </div>
                    {(trackingDetail.order.tip_paise ?? 0) > 0 && (
                      <div className="flex justify-between text-[#008F4C]">
                        <span>Delivery Partner Tip (100% goes to rider)</span>
                        <span className="font-bold tabular-nums">
                          {formatINR(trackingDetail.order.tip_paise ?? 0)}
                        </span>
                      </div>
                    )}
                  </div>
                  <div className="mt-2 flex justify-between border-t border-[#EAECEF] pt-2 text-[14px] font-extrabold text-[#111827]">
                    <span>Grand Total</span>
                    <span className="tabular-nums">
                      {formatINR(trackingDetail.order.total_paise)}
                    </span>
                  </div>
                  <p className="pt-1 text-[11px] text-[#686B78]">
                    All prices inclusive of applicable taxes.
                  </p>
                </div>

                {(trackingDetail.refund_tickets ?? []).length > 0 && (
                  <div className="space-y-2">
                    {(trackingDetail.refund_tickets ?? []).map((ticket) => (
                      <RefundTrackerCard
                        key={ticket.id}
                        ticket={ticket}
                        onUpdated={() =>
                          void loadOrderDetail(trackingDetail.order.id)
                        }
                      />
                    ))}
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setHelpOrderCtx({
                      id: trackingDetail.order.id,
                      code: trackingDetail.order.order_code,
                      driverPhone: trackingDetail.order.driver_phone ?? null,
                      refundTickets: trackingDetail.refund_tickets ?? [],
                    });
                    setHelpOpen(true);
                  }}
                  className="flex h-10 w-full items-center justify-center gap-1.5 rounded-xl border border-[#00A859] bg-[#00A859]/10 text-[12px] font-extrabold text-[#008F4C] hover:bg-[#00A859]/15"
                >
                  <span>Help &amp; Support</span>
                </button>

                {trackingDetail.order.status === "DELIVERED" &&
                  trackingDetail.tax_invoice && (
                    <button
                      type="button"
                      onClick={() => setInvoiceOpen(true)}
                      className="flex h-10 w-full items-center justify-center gap-1.5 rounded-xl border border-[#00A859]/30 bg-[#00A859]/5 text-[12px] font-bold text-[#008F4C] hover:bg-[#00A859]/10"
                    >
                      <ReceiptText className="size-3.5" />
                      <span>View Tax Invoice</span>
                    </button>
                  )}

                {trackingDetail.cancel_policy.can_cancel &&
                  (!cancelConfirmOpen ? (
                    <button
                      type="button"
                      onClick={() => setCancelConfirmOpen(true)}
                      className="h-10 w-full rounded-xl border border-[#D32F2F]/35 bg-white text-[13px] font-bold text-[#D32F2F] hover:bg-[#D32F2F]/5"
                    >
                      Cancel Order
                    </button>
                  ) : (
                    <div className="space-y-2 rounded-xl border border-[#EAECEF] bg-[#F4F5F7] p-3 text-[12px]">
                      <div className="flex items-center gap-1.5 font-bold text-[#111827]">
                        <AlertTriangle className="size-4 text-[#D32F2F]" />
                        <span>Confirm Cancellation</span>
                      </div>
                      <p className="text-[#686B78]">
                        {trackingDetail.cancel_policy.summary}
                      </p>
                      <div className="grid grid-cols-2 gap-2 rounded-lg bg-white p-2 text-[11px] tabular-nums">
                        <div>
                          <p className="text-[#686B78]">Cancellation Fee</p>
                          <p className="font-extrabold text-[#D32F2F]">
                            {formatINR(
                              trackingDetail.cancel_policy
                                .cancellation_fee_paise ?? 0
                            )}
                          </p>
                        </div>
                        <div className="text-right">
                          <p className="text-[#686B78]">Estimated Refund</p>
                          <p className="font-extrabold text-[#008F4C]">
                            {formatINR(
                              trackingDetail.cancel_policy
                                .estimated_refund_paise
                            )}
                          </p>
                        </div>
                      </div>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={cancelling}
                          onClick={() => {
                            setCancelConfirmOpen(false);
                            setCancelError(null);
                          }}
                          className="h-9 flex-1 rounded-lg border border-[#EAECEF] bg-white font-bold text-[#111827]"
                        >
                          Keep Order
                        </button>
                        <button
                          type="button"
                          disabled={cancelling}
                          onClick={() => void handleCancelOrder()}
                          className="h-9 flex-1 rounded-lg bg-[#D32F2F] font-bold text-white disabled:opacity-60"
                        >
                          {cancelling ? "Cancelling..." : "Confirm Cancel"}
                        </button>
                      </div>
                      {cancelError && (
                        <div
                          role="alert"
                          className="rounded-lg border border-[#D32F2F]/25 bg-[#D32F2F]/5 px-2.5 py-2 text-[11px] font-semibold text-[#D32F2F]"
                        >
                          {cancelError}
                        </div>
                      )}
                    </div>
                  ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Compact Section 9(5) Tax Invoice Modal */}
      {invoiceOpen && trackingDetail?.tax_invoice && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Tax Invoice"
          onClick={(e) => {
            if (e.target === e.currentTarget) setInvoiceOpen(false);
          }}
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4 print:static print:bg-white print:p-0"
        >
          <div
            data-print-invoice="true"
            className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl bg-white p-5 print:max-h-none print:max-w-none print:rounded-none print:shadow-none"
          >
            <div className="flex items-center justify-between border-b border-[#EAECEF] pb-3">
              <div>
                <h3 className="text-[16px] font-extrabold text-[#111827]">
                  Tax Invoice
                </h3>
                <p className="font-mono text-[11px] text-[#686B78]">
                  {trackingDetail.tax_invoice.invoice_number}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInvoiceOpen(false)}
                aria-label="Close invoice"
                className="rounded-full p-1.5 text-[#686B78] hover:bg-[#F4F5F7] print:hidden"
              >
                <X className="size-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3 text-[12px]">
              <div className="rounded-xl bg-[#F4F5F7] p-3 text-[#111827]">
                <p className="font-bold">
                  {trackingDetail.tax_invoice.restaurant_name}
                </p>
                <p className="text-[#686B78]">
                  {trackingDetail.tax_invoice.restaurant_area}
                </p>
                <p className="mt-1 text-[11px] text-[#686B78]">
                  Issued:{" "}
                  {new Date(
                    trackingDetail.tax_invoice.issued_at
                  ).toLocaleString()}
                </p>
                <p className="mt-1 text-[11px] text-[#686B78]">
                  Ship to: {trackingDetail.tax_invoice.delivery_address}
                </p>
                <div className="mt-2 border-t border-[#EAECEF] pt-2 text-[10px] leading-relaxed text-[#686B78]">
                  <p>
                    ECO:{" "}
                    <strong className="text-[#111827]">
                      {trackingDetail.tax_invoice.operator_legal_name ??
                        "MUDUNURI PRASHANTH"}
                    </strong>{" "}
                    (
                    {trackingDetail.tax_invoice.operator_trade_name ??
                      "Food Direct"}
                    )
                  </p>
                  <p>
                    Udyam:{" "}
                    {trackingDetail.tax_invoice.udyam_number ??
                      "UDYAM-AP-20-0125704"}{" "}
                    • POS:{" "}
                    {trackingDetail.tax_invoice.place_of_supply ??
                      "Andhra Pradesh (37)"}
                  </p>
                  <p>
                    GSTIN:{" "}
                    {trackingDetail.tax_invoice.operator_gstin ??
                      "GST Registration In Progress (Sec 9(5) ECO)"}
                  </p>
                </div>
              </div>

              <div className="overflow-x-auto">
                <div className="min-w-[340px] space-y-1.5">
                  <div className="grid grid-cols-12 border-b border-[#EAECEF] pb-1 text-[10px] font-bold text-[#686B78] uppercase">
                    <span className="col-span-5">Item</span>
                    <span className="col-span-2 text-right">Taxable</span>
                    <span className="col-span-2 text-right">GST 5%</span>
                    <span className="col-span-3 text-right">Total</span>
                  </div>
                  {trackingDetail.tax_invoice.items.map((item, idx) => (
                    <div
                      key={`${item.name}-${idx}`}
                      className="grid grid-cols-12 py-0.5 tabular-nums"
                    >
                      <span className="col-span-5 pr-1 font-medium text-[#111827]">
                        {item.qty}× {item.name}{" "}
                        <span className="text-[10px] font-normal text-[#686B78]">
                          (SAC {trackingDetail.tax_invoice?.food_sac_code ?? "996331"})
                        </span>
                      </span>
                      <span className="col-span-2 text-right text-[#686B78]">
                        {formatINR(item.taxable_paise)}
                      </span>
                      <span className="col-span-2 text-right text-[#686B78]">
                        {formatINR(item.gst_paise)}
                      </span>
                      <span className="col-span-3 text-right font-semibold text-[#111827]">
                        {formatINR(item.total_paise)}
                      </span>
                    </div>
                  ))}
                  <div className="grid grid-cols-12 border-t border-dashed border-[#EAECEF] pt-1.5 tabular-nums">
                    <span className="col-span-5 pr-1 font-medium text-[#111827]">
                      Delivery Service{" "}
                      <span className="text-[10px] font-normal text-[#686B78]">
                        (SAC{" "}
                        {trackingDetail.tax_invoice.delivery_sac_code ?? "996812"}
                        )
                      </span>
                    </span>
                    <span className="col-span-2 text-right text-[#686B78]">
                      {formatINR(
                        trackingDetail.tax_invoice.delivery.taxable_paise
                      )}
                    </span>
                    <span className="col-span-2 text-right text-[#686B78]">
                      {formatINR(trackingDetail.tax_invoice.delivery.gst_paise)}
                    </span>
                    <span className="col-span-3 text-right font-semibold text-[#111827]">
                      {formatINR(trackingDetail.tax_invoice.delivery.total_paise)}
                    </span>
                  </div>
                  {trackingDetail.tax_invoice.platform_fee_paise > 0 && (
                    <div className="grid grid-cols-12 border-t border-dashed border-[#EAECEF] pt-1.5 tabular-nums">
                      <span className="col-span-5 pr-1 font-medium text-[#111827]">
                        Platform Convenience Fee{" "}
                        <span className="text-[10px] font-normal text-[#686B78]">
                          (SAC{" "}
                          {trackingDetail.tax_invoice.platform_fee_sac_code ??
                            "998599"}
                          )
                        </span>
                      </span>
                      <span className="col-span-2 text-right text-[#686B78]">
                        {formatINR(
                          trackingDetail.tax_invoice.platform_fee_paise
                        )}
                      </span>
                      <span className="col-span-2 text-right text-[#686B78]">
                        {formatINR(0)}
                      </span>
                      <span className="col-span-3 text-right font-semibold text-[#111827]">
                        {formatINR(
                          trackingDetail.tax_invoice.platform_fee_paise
                        )}
                      </span>
                    </div>
                  )}
                </div>
              </div>

              <div className="space-y-1 rounded-xl border border-[#EAECEF] bg-[#F4F5F7] p-3 tabular-nums">
                <div className="flex justify-between">
                  <span className="text-[#686B78]">Taxable Value</span>
                  <span className="font-semibold text-[#111827]">
                    {formatINR(trackingDetail.tax_invoice.total_taxable_paise)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#686B78]">CGST (2.5%)</span>
                  <span className="font-semibold text-[#111827]">
                    {formatINR(trackingDetail.tax_invoice.cgst_paise)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#686B78]">SGST (2.5%)</span>
                  <span className="font-semibold text-[#111827]">
                    {formatINR(trackingDetail.tax_invoice.sgst_paise)}
                  </span>
                </div>
                <div className="flex justify-between border-t border-[#EAECEF] pt-2 text-[14px] font-extrabold text-[#111827]">
                  <span>Total</span>
                  <span>
                    {formatINR(trackingDetail.tax_invoice.grand_total_paise)}
                  </span>
                </div>
              </div>

              <p className="text-[11px] leading-relaxed text-[#686B78]">
                {trackingDetail.tax_invoice.section_9_5_note}
              </p>

              <div className="flex gap-2 print:hidden">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#00A859] text-[12px] font-bold text-white hover:bg-[#008F4C]"
                >
                  <Printer className="size-3.5" />
                  <span>Print / Save PDF</span>
                </button>
                <button
                  type="button"
                  onClick={() => setInvoiceOpen(false)}
                  className="h-10 flex-1 rounded-xl bg-[#111827] text-[12px] font-bold text-white hover:bg-[#111827]/90"
                >
                  Close Invoice
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {/* Cross-Restaurant Cart Replace Modal */}
      {pendingCartReplace && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Replace cart items"
          onClick={(e) => {
            if (e.target === e.currentTarget) setPendingCartReplace(null);
          }}
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/55 p-4"
        >
          <div className="w-full max-w-sm space-y-4 rounded-2xl bg-white p-5">
            <div className="space-y-1.5">
              <h3 className="text-[16px] font-extrabold text-[#111827]">
                Replace cart items from {cartRest?.name}?
              </h3>
              <p className="text-[13px] leading-relaxed text-[#686B78]">
                Your cart currently contains dishes from{" "}
                <strong className="text-[#111827]">{cartRest?.name}</strong>. Do
                you want to discard them and add items from{" "}
                <strong className="text-[#111827]">
                  {pendingCartReplace.rest.name}
                </strong>
                ?
              </p>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setPendingCartReplace(null)}
                className="h-10 flex-1 rounded-xl border border-[#EAECEF] bg-white text-[13px] font-bold text-[#111827] hover:bg-[#F4F5F7]"
              >
                Keep Current
              </button>
              <button
                type="button"
                onClick={confirmReplaceCart}
                className="h-10 flex-1 rounded-xl bg-[#00A859] text-[13px] font-bold text-white hover:bg-[#008F4C]"
              >
                Replace Cart
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Photo 1 Lightbox: Order Picked Up — View Packed Order */}
      {packedPhotoOpen && trackingDetail?.order.pickup_bill_photo_url && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Packed Order Photo"
          onClick={(e) => {
            if (e.target === e.currentTarget) setPackedPhotoOpen(false);
          }}
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/75 p-4"
        >
          <div className="w-full max-w-md space-y-3 rounded-2xl bg-white p-4">
            <div className="flex items-center justify-between">
              <h3 className="text-[15px] font-extrabold text-[#111827]">
                Packed Order + Printed Bill
              </h3>
              <button
                type="button"
                aria-label="Close packed order photo"
                onClick={() => setPackedPhotoOpen(false)}
                className="flex size-8 items-center justify-center rounded-full bg-[#F4F5F7]"
              >
                <X className="size-4" />
              </button>
            </div>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={trackingDetail.order.pickup_bill_photo_url}
              alt="Packed order with printed bill"
              className="max-h-[65dvh] w-full rounded-xl border border-[#EAECEF] object-contain"
            />
            <p className="text-[11px] text-[#686B78]">
              Captured live by your delivery partner before sealing the order at{" "}
              {trackingDetail.restaurant?.name ?? "the restaurant"}.
            </p>
          </div>
        </div>
      )}

      {/* Path 2 Modal: Item Missing / Damaged */}
      {issueModalOpen && trackingDetail && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Report Missing or Damaged Item"
          onClick={(e) => {
            if (e.target === e.currentTarget && !handoverBusy) {
              setIssueModalOpen(false);
              setHandoverError(null);
            }
          }}
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 p-4"
        >
          <div className="w-full max-w-md space-y-3 rounded-2xl bg-white p-5">
            <div className="flex items-center justify-between">
              <h3 className="text-[15px] font-extrabold text-[#111827]">
                Report Missing / Damaged Item
              </h3>
              <button
                type="button"
                aria-label="Close missing or damaged item modal"
                onClick={() => {
                  setIssueModalOpen(false);
                  setHandoverError(null);
                }}
                className="flex size-8 items-center justify-center rounded-full bg-[#F4F5F7]"
              >
                <X className="size-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 gap-2">
              <button
                type="button"
                onClick={() => setIssueAction("PARTIAL_REFUND")}
                className={`rounded-xl border p-3 text-left text-[12px] ${
                  issueAction === "PARTIAL_REFUND"
                    ? "border-[#00A859] bg-[#00A859]/10 font-bold text-[#111827]"
                    : "border-[#EAECEF] bg-white text-[#686B78]"
                }`}
              >
                (a) Keep available items &amp; refund missing/damaged item(s)
              </button>
              <button
                type="button"
                onClick={() => setIssueAction("FULL_REJECT")}
                className={`rounded-xl border p-3 text-left text-[12px] ${
                  issueAction === "FULL_REJECT"
                    ? "border-[#D32F2F] bg-[#D32F2F]/10 font-bold text-[#D32F2F]"
                    : "border-[#EAECEF] bg-white text-[#686B78]"
                }`}
              >
                (b) Reject full order &amp; get Return OTP
              </button>
            </div>

            {issueAction === "PARTIAL_REFUND" && (
              <div className="space-y-1.5 rounded-xl border border-[#EAECEF] bg-[#F9FAFB] p-3 text-[12px]">
                <p className="font-bold text-[#111827]">
                  Select affected item(s):
                </p>
                {trackingDetail.items.map((it) => {
                  const checked = issueSelectedIds.includes(it.id);
                  return (
                    <label key={it.id} className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => {
                          setIssueSelectedIds((prev) =>
                            e.target.checked
                              ? [...prev, it.id]
                              : prev.filter((id) => id !== it.id)
                          );
                        }}
                        className="size-4 accent-[#D32F2F]"
                      />
                      <span>
                        {it.qty} × {it.item_name_snapshot}
                      </span>
                    </label>
                  );
                })}
              </div>
            )}

            <textarea
              value={issueNotes}
              onChange={(e) => setIssueNotes(e.target.value)}
              rows={2}
              placeholder="Optional note about missing/damaged items..."
              className="w-full rounded-xl border border-[#EAECEF] p-2.5 text-[12px]"
            />

            {handoverError && (
              <div
                role="alert"
                className="rounded-xl border border-[#D32F2F]/25 bg-[#D32F2F]/5 px-3 py-2 text-[12px] font-semibold text-[#D32F2F]"
              >
                {handoverError}
              </div>
            )}

            <button
              type="button"
              disabled={
                handoverBusy ||
                (issueAction === "PARTIAL_REFUND" &&
                  issueSelectedIds.length === 0)
              }
              onClick={() =>
                void handleReportDoorstepIssue(trackingDetail.order.id)
              }
              className="h-11 w-full rounded-xl bg-[#D32F2F] text-[13px] font-extrabold text-white disabled:opacity-50"
            >
              {handoverBusy
                ? "Submitting..."
                : "Notify Driver to Take Open-Bag Photo"}
            </button>
          </div>
        </div>
      )}

      {/* Path 3 Modal: Skip Check & Leave at Gate Waiver */}
      {gateDropModalOpen && trackingDetail && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Skip Check and Leave at Gate"
          onClick={(e) => {
            if (e.target === e.currentTarget && !handoverBusy) {
              setGateDropModalOpen(false);
              setHandoverError(null);
            }
          }}
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 p-4"
        >
          <div className="w-full max-w-sm space-y-4 rounded-2xl bg-white p-5">
            <h3 className="text-[16px] font-extrabold text-[#111827]">
              Skip Check &amp; Leave at Gate?
            </h3>
            <p className="rounded-xl border border-[#D32F2F]/25 bg-[#D32F2F]/5 p-3 text-[12px] font-semibold text-[#D32F2F]">
              Missing-item and spillage refund claims will not apply after a
              gate drop.
            </p>
            <p className="text-[12px] text-[#686B78]">
              Your Delivery OTP will be waived and your rider will complete the
              drop using the GPS-locked handover photo. Food-quality claims
              remain open for 2 hours with a photo.
            </p>
            {handoverError && (
              <div
                role="alert"
                className="rounded-xl border border-[#D32F2F]/25 bg-[#D32F2F]/5 px-3 py-2 text-[12px] font-semibold text-[#D32F2F]"
              >
                {handoverError}
              </div>
            )}
            <div className="flex gap-2">
              <button
                type="button"
                disabled={handoverBusy}
                onClick={() => {
                  setGateDropModalOpen(false);
                  setHandoverError(null);
                }}
                className="h-10 flex-1 rounded-xl border border-[#EAECEF] text-[12px] font-bold text-[#111827]"
              >
                Go Back
              </button>
              <button
                type="button"
                disabled={handoverBusy}
                onClick={() =>
                  void handleConfirmGateDrop(trackingDetail.order.id)
                }
                className="h-10 flex-1 rounded-xl bg-[#111827] text-[12px] font-extrabold text-white disabled:opacity-50"
              >
                {handoverBusy ? "Confirming..." : "Confirm Gate Drop"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Phone Verified Confirmation Toast */}
      {phoneVerifiedBanner && (
        <div className="fixed inset-x-0 bottom-5 z-[70] flex justify-center px-4">
          <div className="inline-flex items-center gap-2 rounded-full bg-[#111827] px-4 py-2.5 text-[13px] font-bold text-white shadow-lg">
            <CheckCircle2 className="size-4 text-[#00E077]" />
            <span>{phoneVerifiedBanner}</span>
          </div>
        </div>
      )}

      {/* Edit Profile Modal (Name editable, Phone strictly locked) */}
      <EditProfileModal
        open={editProfileOpen}
        user={me?.user ?? null}
        onClose={() => setEditProfileOpen(false)}
        onSaved={async (updated) => {
          setMe((prev) =>
            prev
              ? {
                  ...prev,
                  user: {
                    ...prev.user,
                    full_name: updated.full_name,
                    phone: updated.phone || prev.user.phone,
                    phone_verified:
                      updated.phone_verified ?? prev.user.phone_verified,
                  },
                }
              : prev
          );
          await loadMe();
        }}
        onVerifyPhone={() => {
          setEditProfileOpen(false);
          setPhoneVerifyReason("profile");
          setPhoneVerifyOpen(true);
        }}
      />

      {/* Zero-Cost Reverse WhatsApp Phone Verification Modal */}
      <WhatsAppVerifyModal
        open={phoneVerifyOpen}
        triggerReason={phoneVerifyReason}
        onClose={() => setPhoneVerifyOpen(false)}
        onVerified={async (phone) => {
          setMe((prev) =>
            prev
              ? {
                  ...prev,
                  user: {
                    ...prev.user,
                    phone,
                    phone_verified: true,
                  },
                }
              : prev
          );
          setPhoneVerifiedBanner(`Phone verified (${phone})`);
          setTimeout(() => setPhoneVerifiedBanner(null), 4000);
          await loadMe();
        }}
      />

      {/* Help & Support Triage Modal */}
      <HelpSupportModal
        open={helpOpen}
        orderId={helpOrderCtx?.id ?? null}
        orderCode={helpOrderCtx?.code ?? null}
        driverPhone={helpOrderCtx?.driverPhone ?? null}
        refundTickets={helpOrderCtx?.refundTickets ?? []}
        isSignedIn={Boolean(me)}
        recentOrders={orders.slice(0, 10).map((o) => ({
          id: o.id,
          order_code: o.order_code,
          status: o.status,
          restaurant_name: o.restaurant?.name ?? null,
          created_at: o.created_at,
        }))}
        onClose={() => {
          setHelpOpen(false);
          setHelpOrderCtx(null);
        }}
        onOrderRefresh={() => {
          const targetId = helpOrderCtx?.id ?? trackingDetail?.order.id;
          if (targetId) void loadOrderDetail(targetId);
          void loadOrders();
        }}
        onOpenCancel={(targetOrderId) => {
          if (trackingDetail?.order.id === targetOrderId) {
            setCancelError(null);
            setCancelConfirmOpen(true);
            return;
          }
          setTrackingOrderId(targetOrderId);
          setTrackingError(null);
          setCancelError(null);
          setCancelConfirmOpen(true);
          void loadOrderDetail(targetOrderId);
        }}
      />
    </div>
  );
}
