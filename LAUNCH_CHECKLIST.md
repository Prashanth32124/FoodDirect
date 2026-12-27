# Food Direct — Production & Vijayawada Pilot Launch Checklist

A concise runbook for taking Food Direct live in the **Benz Circle 2.5 km pilot zone (Vijayawada)**.

---

## 1. Supabase Production Setup (`ap-south-1` Mumbai)

- [ ] Create a production Supabase project in **Mumbai (`ap-south-1`)**.
- [ ] Run SQL migrations in order via Supabase SQL Editor or CLI:
  1. `supabase/migrations/001_initial_schema.sql`
  2. `supabase/migrations/002_wallet_rpcs_and_rls.sql`
- [ ] Verify database security invariants:
  - [ ] Row-Level Security (RLS) is **ENABLED** on all 9 tables (`users`, `restaurants`, `menu_items`, `wallet_accounts`, `wallet_ledger`, `orders`, `order_items`, `payout_transfers`, `driver_profiles`).
  - [ ] `wallet_ledger` immutability trigger blocks `UPDATE` and `DELETE`.
  - [ ] All 4 atomic wallet RPCs (`credit_wallet_atomic`, `hold_wallet_atomic`, `release_wallet_hold_atomic`, `capture_wallet_hold_atomic`) are executable **only** by `service_role` (revoked from `PUBLIC`, `anon`, and `authenticated`).
  - [ ] Supabase Realtime publication includes `orders` and `payout_transfers`.
- [ ] Configure a real SMS Phone OTP provider (MSG91 / Twilio / Supabase Auth) and disable any test phone OTP bypasses.

---

## 2. Backend Deployment Environment Checklist (Next.js)

Set these environment variables on your production host (e.g., Vercel / Node host). **Never** expose server-only secrets with `NEXT_PUBLIC_` or inside `/mobile`.

- [ ] **Production Lockouts (CRITICAL):**
  - `NODE_ENV=production`
  - `NEXT_PUBLIC_DEV_AUTH_BYPASS=false`
  - `BYPASS_GPS_FOR_LOCAL_DEV=false`
- [ ] **Supabase Keys:**
  - `NEXT_PUBLIC_SUPABASE_URL`
  - `NEXT_PUBLIC_SUPABASE_ANON_KEY`
  - `SUPABASE_SERVICE_ROLE_KEY` *(server-only)*
- [ ] **Cryptographic & Cron Secrets *(server-only)*:**
  - `QR_HMAC_SECRET` (at least 32 random bytes, hex)
  - `CRON_SECRET` (random secret for scheduled endpoints — leave non-empty)
- [ ] **Payments & Payouts *(server-only)*:**
  - Run dry-run first with `PAYMENT_MODE=sandbox`, then switch to `PAYMENT_MODE=live`.
  - `CASHFREE_APP_ID`
  - `CASHFREE_SECRET_KEY`
  - `CASHFREE_WEBHOOK_SECRET`
  - `CASHFREE_PAYOUT_CLIENT_ID`
  - `CASHFREE_PAYOUT_CLIENT_SECRET`
- [ ] **Pilot Geofence Limits:**
  - `PILOT_CENTER_LAT=16.4971`
  - `PILOT_CENTER_LNG=80.6560`
  - `PILOT_RADIUS_KM=2.5`
  - `MAX_QR_DISTANCE_METERS=80`
- [ ] **Optional Integrations *(server-only)*:**
  - `WHATSAPP_ACCESS_TOKEN` and `WHATSAPP_PHONE_NUMBER_ID` (Meta Cloud API v21.0 merchant alerts)
  - `GOOGLE_MAPS_API_KEY` (road distance matrix; falls back to Haversine × 1.25 if unset)
- [ ] **Cashfree Webhook Registration:**
  - Register `https://<your-domain>/api/webhooks/cashfree` in Cashfree PG Dashboard for `PAYMENT_SUCCESS_WEBHOOK`, `PAYMENT_FAILED_WEBHOOK`, and `PAYMENT_USER_DROPPED_WEBHOOK`.
- [ ] **Scheduled Cron Jobs** (send header `x-cron-secret: <CRON_SECRET>`):
  - Every **1 minute**: `POST https://<your-domain>/api/orders/expire-unconfirmed`
  - Every **2 minutes**: `POST https://<your-domain>/api/admin/payouts/retry-pending`

---

## 3. Android Pilot APK Build & Distribution (`mobile/`)

- [ ] Configure EAS environment variables for `preview` and `production`:
  - `EXPO_PUBLIC_API_BASE_URL=https://<your-domain>`
  - `EXPO_PUBLIC_SUPABASE_URL=<prod-supabase-url>`
  - `EXPO_PUBLIC_SUPABASE_ANON_KEY=<prod-supabase-anon-key>`
  - *(Note: `EXPO_PUBLIC_DEV_AUTH_BYPASS` is locked to `"false"` in `mobile/eas.json` for both `preview` and `production` profiles.)*
- [ ] Build sideloadable APK for pilot riders, merchants, and beta customers:
  ```bash
  cd mobile
  eas build -p android --profile preview
  ```
- [ ] Distribute the generated `.apk` link to pilot Android devices and confirm Camera, Location (Precise GPS), and Vibration permissions grant cleanly.
- [ ] When ready for Google Play Store submission, build the AAB:
  ```bash
  cd mobile
  eas build -p android --profile production
  ```

---

## 4. Day-1 Vijayawada Pilot Field Test

- [ ] Log in to `/admin` using your admin account.
- [ ] Onboard the **3 partner kitchens** in the Benz Circle 2.5 km zone:
  - Verify exact restaurant GPS coordinates (`lat`, `lng`), dine-in menu prices (`₹0` markup), and Cashfree Payouts `pg_beneficiary_id`.
- [ ] Print and laminate the **3 high-contrast Counter QR standees** from `/admin/restaurants/[id]/qr` and place them at each cashier counter.
- [ ] Execute **1 live ₹10 end-to-end test order**:
  1. Customer places order & pays via live UPI.
  2. Kitchen receives alert & taps **Available — Start Preparing** within 3 minutes.
  3. Pilot rider goes **Online**, accepts job, taps **I Have Arrived at Restaurant**.
  4. Rider scans the laminated Counter QR within **80m** GPS radius.
  5. Confirm the cashier receives instant settlement and rider sees the full-screen emerald receipt.
  6. Customer shares 4-digit **Delivery OTP**; rider completes delivery and receives instant `DRIVER_EARNING`.
- [ ] Open `/admin/finance` for today's IST date and confirm:
  - **`RECONCILED ✓`** badge with `reconciliation_diff_paise === 0` (`₹0.00`).
  - Zero unresolved alerts in the **Urgent Payout Alerts** banner.
