import type { RestaurantOpeningHoursIst } from "@/lib/restaurant-hours";

export type { RestaurantOpeningHoursIst };

export type UserRole = "customer" | "driver" | "merchant" | "admin";

export type PartnerApprovalStatus =
  | "NOT_APPLIED"
  | "PENDING"
  | "APPROVED"
  | "REJECTED"
  | "SUSPENDED";

export type PartnerType = "DRIVER" | "MERCHANT";

export type AdminRole = "ADMIN" | "SUPER_ADMIN";

export type AdminInviteStatus = "PENDING" | "ACCEPTED" | "REVOKED";

export type WalletEntryType =
  | "CREDIT"
  | "DEBIT"
  | "HOLD"
  | "RELEASE"
  | "TRAVEL_COMP"
  | "DRIVER_EARNING";

export type CreditWalletEntryType = Extract<
  WalletEntryType,
  "CREDIT" | "TRAVEL_COMP" | "DRIVER_EARNING"
>;

export type OrderStatus =
  | "CREATED"
  | "PAID_ESCROW"
  | "CONFIRMED"
  | "DRIVER_ASSIGNED"
  | "DRIVER_AT_RESTAURANT"
  | "QR_SCANNED_PAID"
  | "OUT_FOR_DELIVERY"
  | "DELIVERED"
  | "CANCELLED_FREE"
  | "CANCELLED_POST_ACCEPT";

export type PayoutRecipientType = "RESTAURANT" | "DRIVER";

export type PayoutStatus =
  | "INITIATED"
  | "SUCCESS"
  | "RETRY"
  | "FAILED"
  | "MANUAL_PAID"
  | "VOIDED";

export type HandoverMode =
  | "ALL_ITEMS_CONFIRMED"
  | "DOORSTEP_ISSUE_OTP"
  | "GATE_DROP_WAIVED"
  | "ADMIN_FORCE_CLOSED";

export type LocationSource = "GPS" | "MAP_PIN";

export type DeliveryOtpType = "DELIVERY" | "ISSUE" | "RETURN";

export interface PhotoCaptureMeta {
  lat: number;
  lng: number;
  captured_at: string;
  accuracy_meters?: number | null;
  distance_meters?: number | null;
  effective_limit_meters?: number | null;
}

export type DoorstepDisputeAction = "PARTIAL_REFUND" | "FULL_REJECT";

export interface DoorstepDisputeItem {
  order_item_id?: string;
  menu_item_id?: string;
  item_name: string;
  qty: number;
  unit_price_paise: number;
}

export interface DoorstepDisputeJson {
  action: DoorstepDisputeAction;
  affected_items: DoorstepDisputeItem[];
  reported_at: string;
  notes?: string | null;
}

export type RefundDestination = "WALLET" | "ORIGINAL_SOURCE";

export type RefundTicketStatus =
  | "ISSUE_LOGGED"
  | "APPROVED"
  | "INITIATED"
  | "CREDITED"
  | "REJECTED";

export type FaultParty = "RESTAURANT" | "RIDER" | "PLATFORM" | "CUSTOMER";

export type SupportTicketCategory =
  | "LIVE_DELAY"
  | "DELIVERED_NOT_RECEIVED"
  | "MISSING_WRONG_ITEM"
  | "FOOD_QUALITY"
  | "PAYMENT_REFUND"
  | "CANCEL_ORDER"
  | "OTP_DEADLOCK"
  | "OTHER";

export type SupportTicketStatus =
  | "OPEN"
  | "IN_PROGRESS"
  | "RESOLVED"
  | "FORCE_CLOSED";

export type PhoneVerificationStatus =
  | "pending"
  | "verified"
  | "expired"
  | "conflict";

export interface UserRow {
  id: string;
  phone: string;
  email?: string | null;
  full_name: string | null;
  role: UserRole;
  is_active: boolean;
  phone_verified?: boolean;
  phone_verified_at?: string | null;
  driver_status?: PartnerApprovalStatus;
  driver_rejection_reason?: string | null;
  merchant_status?: PartnerApprovalStatus;
  merchant_rejection_reason?: string | null;
  admin_role?: AdminRole | null;
  created_at: string;
}

export interface PartnerDocumentItem {
  doc_type: string;
  storage_ref: string;
  file_name: string;
  content_type: string;
  uploaded_at: string;
  signed_url?: string | null;
}

export interface PartnerApplicationRow {
  id: string;
  user_id: string;
  partner_type: PartnerType;
  status: PartnerApprovalStatus;
  rejection_reason: string | null;
  submitted_at: string;
  reviewed_at: string | null;
  reviewed_by: string | null;
  documents_json: PartnerDocumentItem[];
  metadata_json: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface AdminInviteRow {
  id: string;
  email: string;
  admin_role: "ADMIN";
  invited_by: string | null;
  status: AdminInviteStatus;
  accepted_user_id: string | null;
  accepted_at: string | null;
  revoked_at: string | null;
  revoked_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface PhoneVerificationChallengeRow {
  id: string;
  user_id: string;
  code: string;
  status: PhoneVerificationStatus;
  error_message: string | null;
  verified_phone: string | null;
  expires_at: string;
  consumed_at: string | null;
  created_at: string;
}

export interface RestaurantRow {
  id: string;
  owner_user_id: string;
  name: string;
  area: string;
  address: string;
  lat: number;
  lng: number;
  qr_secret_token: string;
  qr_token_version?: number;
  payu_child_merchant_key?: string | null;
  payout_account_holder?: string | null;
  payout_upi_id?: string | null;
  payout_bank_last4?: string | null;
  payout_ifsc?: string | null;
  settlement_mode?: "ledger_manual" | "payu_split";
  pg_beneficiary_id: string | null;
  is_open: boolean;
  opening_hours_ist?: RestaurantOpeningHoursIst | null;
  avg_prep_mins: number;
  delivery_radius_km?: number | string | null;
  created_at: string;
}

export type SettlementSplitRestaurantStatus =
  | "HELD_PENDING_PICKUP"
  | "RELEASED_ON_QR_SCAN"
  | "PAYU_RELEASE_REQUESTED"
  | "SETTLED"
  | "REFUNDED_REVERSED";

export type SettlementSplitDriverStatus =
  | "HELD_PENDING_DELIVERY"
  | "CREDITED_TO_WALLET"
  | "REFUNDED_REVERSED";

export type PayuSettlementStatus =
  | "PENDING"
  | "IN_PROGRESS"
  | "SETTLED"
  | "FAILED"
  | "API_UNAVAILABLE";

export type PayuSettlementSyncSource = "CRON" | "ADMIN" | "WEBHOOK";

export type OutgoingUtrSource =
  | "MANUAL_ADMIN"
  | "PAYU_SPLIT_SYNC"
  | "PAYU_SPLIT_WEBHOOK";

export type PayuSettlementScope =
  | "GATEWAY_INBOUND"
  | "MERCHANT_SPLIT_OUTGOING";

export type PayuSettlementSyncRunStatus =
  | "OK"
  | "PARTIAL"
  | "API_UNAVAILABLE"
  | "SKIPPED_UNCONFIGURED"
  | "ERROR";

export interface OrderSettlementSplitRow {
  id: string;
  order_id: string;
  restaurant_id: string;
  driver_id: string | null;
  gross_total_paise: number;
  restaurant_amount_paise: number;
  driver_delivery_paise: number;
  driver_tip_paise: number;
  platform_fee_paise: number;
  restaurant_status: SettlementSplitRestaurantStatus;
  driver_status: SettlementSplitDriverStatus;
  qr_scanned_at: string | null;
  qr_scanned_by: string | null;
  qr_scan_distance_m: number | null;
  qr_proximity_flagged: boolean;
  payu_split_ref: string | null;
  payu_release_response: Record<string, unknown> | null;
  settled_at: string | null;
  settlement_utr: string | null;
  gateway_payment_id?: string | null;
  gateway_settlement_id?: string | null;
  gateway_settlement_utr?: string | null;
  gateway_settlement_status?: PayuSettlementStatus;
  gateway_settled_at?: string | null;
  gateway_synced_at?: string | null;
  gateway_sync_source?: PayuSettlementSyncSource | null;
  outgoing_utr_source?: OutgoingUtrSource | null;
  outgoing_utr_matches_customer_ref?: boolean;
  created_at: string;
  updated_at: string;
}

export interface PayuGatewaySettlementRow {
  id: string;
  idempotency_key: string;
  settlement_scope: PayuSettlementScope;
  order_id: string | null;
  split_id: string | null;
  mihpayid: string | null;
  txnid: string | null;
  payu_settlement_id: string | null;
  utr_number: string | null;
  merchant_mid: string | null;
  amount_paise: number | null;
  settlement_status: PayuSettlementStatus;
  settled_at: string | null;
  sync_source: PayuSettlementSyncSource;
  synced_at: string;
  created_at: string;
  updated_at: string;
}

export interface PayuSettlementSyncRunRow {
  id: string;
  trigger_source: PayuSettlementSyncSource;
  status: PayuSettlementSyncRunStatus;
  date_ist: string | null;
  fetched_count: number;
  matched_orders_count: number;
  gateway_utrs_recorded: number;
  merchant_utrs_recorded: number;
  http_status: number | null;
  message: string | null;
  triggered_by: string | null;
  started_at: string;
  finished_at: string;
}

export interface MenuItemRow {
  id: string;
  restaurant_id: string;
  name: string;
  category: string;
  is_veg: boolean;
  dine_in_price_paise: number;
  is_available: boolean;
  menu_proof_photo_url: string | null;
  created_at: string;
}

export interface WalletAccountRow {
  id: string;
  user_id: string;
  cached_balance_paise: number;
  held_balance_paise: number;
  updated_at: string;
}

export interface WalletLedgerRow {
  id: string;
  wallet_id: string;
  order_id: string | null;
  entry_type: WalletEntryType;
  amount_paise: number;
  balance_after_paise: number;
  note: string | null;
  idempotency_key: string;
  created_at: string;
}

export interface OrderRow {
  id: string;
  order_code: string;
  customer_id: string;
  restaurant_id: string;
  driver_id: string | null;
  status: OrderStatus;
  delivery_address: string;
  delivery_lat: number;
  delivery_lng: number;
  house_flat_no?: string | null;
  building_street?: string | null;
  landmark?: string | null;
  area_locality?: string | null;
  city?: string | null;
  pincode?: string | null;
  delivery_accuracy_m?: number | null;
  location_source?: LocationSource | null;
  distance_meters: number;
  food_base_paise: number;
  food_gst_paise: number;
  food_subtotal_paise: number;
  delivery_base_paise: number;
  delivery_gst_paise: number;
  delivery_fee_paise: number;
  platform_fee_paise: number;
  tip_paise?: number;
  wallet_used_paise: number;
  upi_paid_paise: number;
  total_paise: number;
  delivery_otp?: string | null;
  qr_scanned_at: string | null;
  merchant_deadline_at: string | null;
  merchant_ready_at?: string | null;
  driver_arrived_at?: string | null;
  accepted_at?: string | null;
  driver_assigned_at?: string | null;
  deadlock_escalated_at?: string | null;
  pickup_bill_photo_url?: string | null;
  pickup_photo_meta?: PhotoCaptureMeta | null;
  handover_photo_url?: string | null;
  handover_photo_meta?: PhotoCaptureMeta | null;
  dispute_open_bag_photo_url?: string | null;
  dispute_open_bag_photo_meta?: PhotoCaptureMeta | null;
  all_items_confirmed?: boolean;
  handover_mode?: HandoverMode | null;
  otp_unlocked_at?: string | null;
  otp_verified_at?: string | null;
  doorstep_dispute_json?: DoorstepDisputeJson | null;
  cancel_stage: string | null;
  is_test_archived?: boolean;
  test_archive_reason?: string | null;
  client_idempotency_key?: string | null;
  pg_payment_session_id?: string | null;
  pg_payment_id?: string | null;
  delivered_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface OrderDeliveryOtpRow {
  order_id: string;
  otp_code: string;
  otp_type?: DeliveryOtpType;
  failed_attempts: number;
  locked_until: string | null;
  updated_at: string;
}

export interface OrderItemRow {
  id: string;
  order_id: string;
  menu_item_id: string;
  item_name_snapshot: string;
  qty: number;
  unit_base_price_paise: number;
  unit_gst_paise: number;
  unit_price_paise: number;
}

export interface PayoutTransferRow {
  id: string;
  order_id: string;
  recipient_type: PayoutRecipientType;
  recipient_id: string;
  amount_paise: number;
  pg_transfer_ref: string | null;
  status: PayoutStatus;
  retry_count: number;
  last_error: string | null;
  overridden_by?: string | null;
  overridden_at?: string | null;
  override_note?: string | null;
  idempotency_key: string;
  created_at: string;
  updated_at: string;
}

export interface DriverProfileRow {
  user_id: string;
  vehicle_number: string | null;
  is_online: boolean;
  current_lat: number | null;
  current_lng: number | null;
  current_heading: number | null;
  location_updated_at: string | null;
  last_ping_at: string | null;
  pg_beneficiary_id: string | null;
}

export interface WalletSummary {
  cached_balance_paise: number;
  held_balance_paise: number;
}

export type WalletTopupStatus = "PENDING" | "PAID" | "FAILED";

export interface WalletTopupOrderRow {
  id: string;
  user_id: string;
  amount_paise: number;
  status: WalletTopupStatus;
  payment_session_id: string | null;
  cf_order_id: string | null;
  cf_payment_id: string | null;
  created_at: string;
  updated_at: string;
}

export type PushPlatform = "android" | "ios" | "web";

export interface UserPushTokenRow {
  user_id: string;
  expo_push_token: string;
  platform: PushPlatform;
  updated_at: string;
}

export interface RefundTicketRow {
  id: string;
  order_id: string;
  customer_id: string;
  issue_type: string;
  refund_amount_paise: number;
  destination: RefundDestination;
  status: RefundTicketStatus;
  rrn_number: string | null;
  fault_party: FaultParty | null;
  claim_photo_url: string | null;
  claim_photo_meta: PhotoCaptureMeta | null;
  priority: number;
  notes: string | null;
  affected_items_json: DoorstepDisputeItem[] | null;
  refund_idempotency_key: string | null;
  gateway_refund_id?: string | null;
  gateway_refund_meta?: Record<string, unknown> | null;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
}

export interface SupportTicketRow {
  id: string;
  order_id: string | null;
  user_id: string;
  reporter_role: UserRole;
  category: SupportTicketCategory;
  priority: number;
  status: SupportTicketStatus;
  summary: string;
  metadata_json: Record<string, unknown> | null;
  refund_ticket_id: string | null;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
  resolved_by: string | null;
}

export interface PlatformSettingsRow {
  id: "global";
  support_open_time: string;
  support_close_time: string;
  checkout_cutoff_mins_before_close: number;
  timezone: string;
  ordering_paused_override: boolean;
  updated_by: string | null;
  updated_at: string;
}
