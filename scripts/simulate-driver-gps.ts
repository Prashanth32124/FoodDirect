/**
 * Dev-only live driver GPS simulator.
 * Streams 12 interpolated waypoints with heading every 3s to POST /api/driver/location
 * so you can verify smooth marker gliding & private Realtime Broadcast updates locally.
 *
 * Usage:
 *   npx tsx scripts/simulate-driver-gps.ts --order <ORDER_UUID> [--base-url http://127.0.0.1:3000] [--interval 3000]
 */
import fs from "node:fs";
import path from "node:path";

function loadEnvFile(filePath: string) {
  if (!fs.existsSync(filePath)) return;
  const content = fs.readFileSync(filePath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

loadEnvFile(path.resolve(process.cwd(), ".env.local"));
loadEnvFile(path.resolve(process.cwd(), ".env"));

if (process.env.NODE_ENV === "production") {
  console.error("Refusing to run GPS simulator when NODE_ENV=production.");
  process.exit(1);
}

function getArg(flag: string): string | null {
  const idx = process.argv.indexOf(flag);
  if (idx === -1 || idx + 1 >= process.argv.length) return null;
  return process.argv[idx + 1];
}

function computeBearingDeg(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const toDeg = (r: number) => (r * 180) / Math.PI;
  const dLng = toRad(lng2 - lng1);
  const y = Math.sin(dLng) * Math.cos(toRad(lat2));
  const x =
    Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
    Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(dLng);
  return Math.round((toDeg(Math.atan2(y, x)) + 360) % 360);
}

async function main() {
  const orderId = getArg("--order");
  if (!orderId) {
    console.error(
      "Usage: npx tsx scripts/simulate-driver-gps.ts --order <ORDER_UUID> [--base-url http://127.0.0.1:3000] [--interval 3000]"
    );
    process.exit(1);
  }

  const baseUrl = (getArg("--base-url") ?? "http://127.0.0.1:3000").replace(
    /\/+$/,
    ""
  );
  const intervalMs = Math.max(1000, Number(getArg("--interval") ?? 3000));
  const phaseArg = (getArg("--phase") ?? "auto").toLowerCase();
  const steps = Math.max(2, Number(getArg("--steps") ?? 12));

  const { createClient } = await import("@supabase/supabase-js");
  const { DEV_SEED_USERS, signDevSessionToken } = await import(
    "../src/lib/dev-session"
  );

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceKey) {
    console.error("Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY.");
    process.exit(1);
  }

  const admin = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: order, error: orderErr } = await admin
    .from("orders")
    .select("id, order_code, status, driver_id, restaurant_id, delivery_lat, delivery_lng")
    .eq("id", orderId)
    .single();

  if (orderErr || !order) {
    console.error("Order not found:", orderErr?.message ?? orderId);
    process.exit(1);
  }

  const { data: restaurant, error: restErr } = await admin
    .from("restaurants")
    .select("name, lat, lng")
    .eq("id", order.restaurant_id)
    .single();

  if (restErr || !restaurant) {
    console.error("Restaurant not found:", restErr?.message);
    process.exit(1);
  }

  const driverId = order.driver_id ?? DEV_SEED_USERS.driver.id;
  await admin.from("driver_profiles").upsert(
    { user_id: driverId, is_online: true },
    { onConflict: "user_id" }
  );

  const driverUser = {
    ...DEV_SEED_USERS.driver,
    id: driverId,
  };
  const token = await signDevSessionToken(driverUser);

  const restLat = Number(restaurant.lat);
  const restLng = Number(restaurant.lng);
  const dropLat = Number(order.delivery_lat);
  const dropLng = Number(order.delivery_lng);

  const effectivePhase =
    phaseArg === "to-restaurant" || phaseArg === "to-customer"
      ? phaseArg
      : order.status === "QR_SCANNED_PAID" || order.status === "OUT_FOR_DELIVERY"
        ? "to-customer"
        : "to-restaurant";

  // Pre-pickup starts ~750m southwest of the restaurant and glides to pickup
  const startLat = effectivePhase === "to-restaurant" ? restLat - 0.0048 : restLat;
  const startLng = effectivePhase === "to-restaurant" ? restLng - 0.0048 : restLng;
  const endLat = effectivePhase === "to-restaurant" ? restLat : dropLat;
  const endLng = effectivePhase === "to-restaurant" ? restLng : dropLng;

  console.log(
    `Simulating ${steps} GPS ticks [${effectivePhase}] for ${order.order_code} (${restaurant.name}) every ${intervalMs}ms via ${baseUrl}`
  );

  for (let i = 0; i < steps; i += 1) {
    const t = i / (steps - 1);
    const lat = Number((startLat + (endLat - startLat) * t).toFixed(6));
    const lng = Number((startLng + (endLng - startLng) * t).toFixed(6));
    const nextT = Math.min(1, (i + 1) / (steps - 1));
    const nextLat = startLat + (endLat - startLat) * nextT;
    const nextLng = startLng + (endLng - startLng) * nextT;
    const heading =
      i < steps - 1
        ? computeBearingDeg(lat, lng, nextLat, nextLng)
        : computeBearingDeg(startLat, startLng, endLat, endLng);

    const res = await fetch(`${baseUrl}/api/driver/location`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ lat, lng, heading }),
    });

    const body = await res.text();
    console.log(
      `[${i + 1}/${steps}] HTTP ${res.status} lat=${lat} lng=${lng} heading=${heading}° -> ${body}`
    );

    if (i < steps - 1) {
      await new Promise((r) => setTimeout(r, intervalMs));
    }
  }
  console.log("GPS simulation complete.");
}

void main();
