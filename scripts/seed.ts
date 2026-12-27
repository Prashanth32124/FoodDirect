import fs from "node:fs";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import { DEV_SEED_USERS } from "../src/lib/dev-session";
import { generateSignedQrPayload } from "../src/lib/qr-core";

// Safeguard: explicitly load .env.local (falling back to .env) because tsx
// does not auto-load Next.js environment files.
function loadEnvFiles() {
  const cwd = process.cwd();
  const envLocal = path.join(cwd, ".env.local");
  const envDefault = path.join(cwd, ".env");

  if (fs.existsSync(envLocal)) {
    process.loadEnvFile(envLocal);
  } else if (fs.existsSync(envDefault)) {
    process.loadEnvFile(envDefault);
  }
}

loadEnvFiles();

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const qrHmacSecret = process.env.QR_HMAC_SECRET;

if (!supabaseUrl || !serviceRoleKey || !qrHmacSecret) {
  console.error(
    "Missing NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, or QR_HMAC_SECRET. Populate .env.local first."
  );
  process.exit(1);
}

const supabase = createClient(supabaseUrl, serviceRoleKey, {
  auth: {
    autoRefreshToken: false,
    persistSession: false,
  },
});

interface SeedMenuItem {
  id: string;
  name: string;
  category: string;
  is_veg: boolean;
  dine_in_price_paise: number;
}

interface SeedRestaurant {
  id: string;
  owner_user_id: string;
  name: string;
  area: string;
  address: string;
  lat: number;
  lng: number;
  avg_prep_mins: number;
  pg_beneficiary_id: string;
  items: SeedMenuItem[];
}

// 3 distinct merchant owner accounts — 1 restaurant per merchant for strict isolation
const EXTRA_MERCHANT_USERS = [
  {
    id: "55555555-5555-4555-8555-555555555555",
    phone: "+919000000005",
    full_name: "Godavari Mess Owner",
    role: "merchant" as const,
    is_active: true,
  },
  {
    id: "66666666-6666-4666-8666-666666666666",
    phone: "+919000000006",
    full_name: "Spice Biryani Owner",
    role: "merchant" as const,
    is_active: true,
  },
];

// 3 Vijayawada pilot outlets within 2.5 km of Benz Circle (16.4971, 80.6560)
const PILOT_RESTAURANTS: SeedRestaurant[] = [
  {
    id: "a1111111-1111-4111-8111-111111111101",
    owner_user_id: DEV_SEED_USERS.merchant.id,
    name: "Sri Lakshmi Tiffin Center",
    area: "Benz Circle",
    address: "40-1-52, MG Road, Near Benz Circle, Vijayawada",
    lat: 16.4978,
    lng: 80.6565,
    avg_prep_mins: 15,
    pg_beneficiary_id: "ben_vja_sltc0001",
    items: [
      { id: "b1111111-1111-4111-8111-111111110101", name: "Steamed Idli (2 pcs)", category: "Tiffins", is_veg: true, dine_in_price_paise: 4000 },
      { id: "b1111111-1111-4111-8111-111111110102", name: "Plain Dosa", category: "Tiffins", is_veg: true, dine_in_price_paise: 5500 },
      { id: "b1111111-1111-4111-8111-111111110103", name: "Masala Dosa", category: "Tiffins", is_veg: true, dine_in_price_paise: 7500 },
      { id: "b1111111-1111-4111-8111-111111110104", name: "Pesarattu Upma", category: "Tiffins", is_veg: true, dine_in_price_paise: 8500 },
      { id: "b1111111-1111-4111-8111-111111110105", name: "Ghee Pongal", category: "Tiffins", is_veg: true, dine_in_price_paise: 7000 },
      { id: "b1111111-1111-4111-8111-111111110106", name: "Medu Vada (2 pcs)", category: "Tiffins", is_veg: true, dine_in_price_paise: 4500 },
      { id: "b1111111-1111-4111-8111-111111110107", name: "Poori Bhaji", category: "Tiffins", is_veg: true, dine_in_price_paise: 6500 },
      { id: "b1111111-1111-4111-8111-111111110108", name: "Filter Coffee", category: "Beverages", is_veg: true, dine_in_price_paise: 3000 },
    ],
  },
  {
    id: "a1111111-1111-4111-8111-111111111102",
    owner_user_id: "55555555-5555-4555-8555-555555555555",
    name: "Godavari Homely Andhra Mess",
    area: "Labbipet",
    address: "39-9-18, Venkateswara Swamy Temple St, Labbipet, Vijayawada",
    lat: 16.5018,
    lng: 80.6485,
    avg_prep_mins: 20,
    pg_beneficiary_id: "ben_vja_gham0002",
    items: [
      { id: "b2222222-2222-4222-8222-222222220201", name: "Full Andhra Veg Meals", category: "Meals", is_veg: true, dine_in_price_paise: 13000 },
      { id: "b2222222-2222-4222-8222-222222220202", name: "Curd Rice", category: "Meals", is_veg: true, dine_in_price_paise: 6500 },
      { id: "b2222222-2222-4222-8222-222222220203", name: "Mudda Pappu & Avakaya", category: "Meals", is_veg: true, dine_in_price_paise: 7500 },
      { id: "b2222222-2222-4222-8222-222222220204", name: "Royyala Curry (Prawns)", category: "Curries", is_veg: false, dine_in_price_paise: 24000 },
      { id: "b2222222-2222-4222-8222-222222220205", name: "Gutti Vankaya Curry", category: "Curries", is_veg: true, dine_in_price_paise: 11000 },
      { id: "b2222222-2222-4222-8222-222222220206", name: "Veg Curry Parcel (2 Curries)", category: "Curries", is_veg: true, dine_in_price_paise: 9000 },
      { id: "b2222222-2222-4222-8222-222222220207", name: "Tamarind Pulihora", category: "Meals", is_veg: true, dine_in_price_paise: 6000 },
      { id: "b2222222-2222-4222-8222-222222220208", name: "Spiced Majjiga (Buttermilk)", category: "Beverages", is_veg: true, dine_in_price_paise: 2500 },
    ],
  },
  {
    id: "a1111111-1111-4111-8111-111111111103",
    owner_user_id: "66666666-6666-4666-8666-666666666666",
    name: "Vijayawada Spice Biryani & Curry Point",
    area: "Patamata",
    address: "73-2-14, High School Road, Patamata, Vijayawada",
    lat: 16.4955,
    lng: 80.6665,
    avg_prep_mins: 25,
    pg_beneficiary_id: "ben_vja_vsbc0003",
    items: [
      { id: "b3333333-3333-4333-8333-333333330301", name: "Chicken Dum Biryani", category: "Biryani", is_veg: false, dine_in_price_paise: 22000 },
      { id: "b3333333-3333-4333-8333-333333330302", name: "Fry Piece Chicken Biryani", category: "Biryani", is_veg: false, dine_in_price_paise: 24000 },
      { id: "b3333333-3333-4333-8333-333333330303", name: "Paneer Dum Biryani", category: "Biryani", is_veg: true, dine_in_price_paise: 19000 },
      { id: "b3333333-3333-4333-8333-333333330304", name: "Mutton Dum Biryani", category: "Biryani", is_veg: false, dine_in_price_paise: 31000 },
      { id: "b3333333-3333-4333-8333-333333330305", name: "Chicken 65", category: "Starters", is_veg: false, dine_in_price_paise: 18000 },
      { id: "b3333333-3333-4333-8333-333333330306", name: "Chilli Chicken", category: "Starters", is_veg: false, dine_in_price_paise: 19000 },
      { id: "b3333333-3333-4333-8333-333333330307", name: "Gongura Chicken Curry", category: "Curries", is_veg: false, dine_in_price_paise: 21000 },
      { id: "b3333333-3333-4333-8333-333333330308", name: "Double Ka Meetha", category: "Desserts", is_veg: true, dine_in_price_paise: 7000 },
    ],
  },
];

async function main() {
  const seedList = [
    ...Object.values(DEV_SEED_USERS).map((u) =>
      u.id === DEV_SEED_USERS.merchant.id
        ? { ...u, full_name: "Sri Lakshmi Kitchen Owner" }
        : u
    ),
    ...EXTRA_MERCHANT_USERS,
  ];

  console.log("Seeding 6 fixed Food Direct test users (3 distinct merchants)...");
  const { error: usersError } = await supabase
    .from("users")
    .upsert(seedList, { onConflict: "id" });
  if (usersError) {
    throw new Error(`Failed to seed users: ${usersError.message}`);
  }

  console.log("Ensuring wallet_accounts exist for seeded users...");
  const { error: walletsError } = await supabase.from("wallet_accounts").upsert(
    seedList.map((u) => ({ user_id: u.id })),
    { onConflict: "user_id", ignoreDuplicates: true }
  );
  if (walletsError) {
    throw new Error(`Failed to seed wallet_accounts: ${walletsError.message}`);
  }

  console.log("Seeding driver_profiles for test driver...");
  const { error: driverError } = await supabase.from("driver_profiles").upsert(
    {
      user_id: DEV_SEED_USERS.driver.id,
      vehicle_number: "AP16FD1001",
      is_online: true,
      current_lat: 16.4971,
      current_lng: 80.656,
      last_ping_at: new Date().toISOString(),
    },
    { onConflict: "user_id" }
  );
  if (driverError) {
    throw new Error(`Failed to seed driver_profiles: ${driverError.message}`);
  }

  console.log(
    "Crediting test customer with ₹500.00 (50000 paise) via credit_wallet_atomic..."
  );
  const { data: ledgerRow, error: creditError } = await supabase.rpc(
    "credit_wallet_atomic",
    {
      p_user_id: DEV_SEED_USERS.customer.id,
      p_amount_paise: 50000,
      p_entry_type: "CREDIT",
      p_order_id: null,
      p_note: "Seed initial pilot balance (₹500.00)",
      p_idempotency_key: "seed_customer_initial_credit_v1",
    }
  );
  if (creditError) {
    throw new Error(`Failed to credit customer wallet: ${creditError.message}`);
  }

  console.log("Seeding 3 Vijayawada pilot restaurants + 24 dine-in items...");
  for (const restaurant of PILOT_RESTAURANTS) {
    const qrToken = generateSignedQrPayload(restaurant.id);

    const { error: restError } = await supabase.from("restaurants").upsert(
      {
        id: restaurant.id,
        owner_user_id: restaurant.owner_user_id,
        name: restaurant.name,
        area: restaurant.area,
        address: restaurant.address,
        lat: restaurant.lat,
        lng: restaurant.lng,
        qr_secret_token: qrToken,
        pg_beneficiary_id: restaurant.pg_beneficiary_id,
        is_open: true,
        avg_prep_mins: restaurant.avg_prep_mins,
      },
      { onConflict: "id" }
    );
    if (restError) {
      throw new Error(
        `Failed to seed restaurant ${restaurant.name}: ${restError.message}`
      );
    }

    const { error: menuError } = await supabase.from("menu_items").upsert(
      restaurant.items.map((item) => ({
        id: item.id,
        restaurant_id: restaurant.id,
        name: item.name,
        category: item.category,
        is_veg: item.is_veg,
        dine_in_price_paise: item.dine_in_price_paise,
        is_available: true,
        menu_proof_photo_url: null,
      })),
      { onConflict: "id" }
    );
    if (menuError) {
      throw new Error(
        `Failed to seed menu items for ${restaurant.name}: ${menuError.message}`
      );
    }
  }

  console.log("Seed complete (idempotent).", {
    users: seedList.map((u) => ({ role: u.role, phone: u.phone, id: u.id })),
    restaurants: PILOT_RESTAURANTS.map((r) => ({
      name: r.name,
      area: r.area,
      items: r.items.length,
    })),
    customerLedger: ledgerRow,
  });
}

main().catch((err) => {
  console.error("Seed failed:", err);
  process.exit(1);
});
