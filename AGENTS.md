# Food Direct — Master Engineering & Financial Safety Rules (AGENTS.md)

## Tech Stack
- **Backend API & Admin Web Panel (root):** Next.js 15 (App Router, TypeScript strict mode, Route Handlers in `src/app/api/**` + Zod request validation, Admin Web Panel in `src/app/(admin)/admin/**` with Tailwind CSS + Shadcn/UI)
- **Android Mobile App (`/mobile`):** Expo (React Native, TypeScript strict mode, Expo Router) targeting installable Android `.apk` / `.aab` builds via EAS Build
- **Database, Auth & Realtime:** Supabase (PostgreSQL + Phone OTP + Realtime + Storage; chunked `expo-secure-store` session persistence on mobile)
- **Payments & Payouts:** Adapter pattern on the Next.js backend supporting `PAYMENT_MODE=mock | sandbox | live` (Cashfree PG + Easy Split + Payouts)
- **QR Code:** `qrcode` (server-side HMAC-SHA256 signed generation on Next.js backend) + `expo-camera` (native Android driver QR scanner inside `/mobile`)
- **Testing:** Vitest (backend unit/integration tests) + TypeScript strict checks (`tsc --noEmit` in both root and `/mobile`) + Playwright (Admin/API E2E)

## Non-Negotiable Financial & Security Rules
1. INTEGER PAISE ONLY: Store and compute all money in integer PAISE (e.g., ₹180.50 = 18050). Never use floats for currency.
2. SERVER-SIDE PRICING: Never trust item prices, subtotals, delivery fees, or totals sent from the browser or mobile app (`/mobile`). Always compute totals on the Next.js backend using `menu_items.dine_in_price_paise`.
3. DOUBLE-ENTRY WALLET LEDGER: Never mutate `wallet_accounts` directly. Every balance change MUST run inside an atomic PostgreSQL RPC called from the Next.js backend that inserts an immutable row into `wallet_ledger` with a unique `idempotency_key`.
4. SIGNED WEBHOOKS: Always verify HMAC signatures on payment webhooks before marking orders `PAID_ESCROW`.
5. 5-POINT QR PAYOUT SECURITY: `POST /api/orders/verify-qr-payout` MUST verify inside a DB transaction on the Next.js backend:
   (a) Valid HMAC-SHA256 QR signature
   (b) QR restaurant ID === assigned order's `restaurant_id`
   (c) Haversine GPS distance between driver & restaurant <= `MAX_QR_DISTANCE_METERS` (default 80m)
   (d) Atomic order lock (`status === 'DRIVER_AT_RESTAURANT'` and no prior successful payout)
   (e) Exact server-locked `food_subtotal_paise` with idempotency key `payout_<order_id>`
6. SECRET ISOLATION: Never expose Supabase Service Role keys, QR HMAC secrets, or Payment Gateway secrets in `NEXT_PUBLIC_*` env vars, `EXPO_PUBLIC_*` env vars, or anywhere inside `/mobile`. All privileged operations stay strictly on the Next.js backend.

## Definition of Done for Every Phase
- Root Next.js backend: run `npm run typecheck`, `npm run test`, `npm run lint`, and `npm run build` with zero errors before finishing.
- Mobile app (`/mobile`): run `npx tsc --noEmit` with zero errors before finishing.
- Update `.env.example` and `mobile/.env.example` whenever a new environment variable is added.
