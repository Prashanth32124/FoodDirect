"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  Loader2,
  Plus,
  QrCode,
  Search,
  Store,
  UtensilsCrossed,
  X,
} from "lucide-react";
import { AdminRestaurantQrGrid } from "@/components/admin/AdminRestaurantQrGrid";
import { formatINR } from "@/lib/money";

interface AdminRestaurant {
  id: string;
  owner_user_id: string;
  name: string;
  area: string;
  address: string;
  lat: number;
  lng: number;
  pg_beneficiary_id: string | null;
  qr_token_version?: number;
  is_open: boolean;
  avg_prep_mins: number;
  menu_item_count: number;
  owner: { id: string; phone: string; full_name: string | null } | null;
}

interface FinanceKpiSnapshot {
  reconciliation: {
    total_inflow_paise: number;
    active_escrow_held_paise: number;
    gst_payable_paise: number;
    restaurant_payouts_pending_paise: number;
  };
  urgent_payouts: Array<{ id: string }>;
  urgent_total_paise?: number;
}

export function AdminDashboard() {
  const [restaurants, setRestaurants] = useState<AdminRestaurant[]>([]);
  const [kpis, setKpis] = useState<FinanceKpiSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "open" | "closed">(
    "all"
  );
  const [modalOpen, setModalOpen] = useState(false);

  // Add Restaurant form state
  const [name, setName] = useState("");
  const [area, setArea] = useState("");
  const [address, setAddress] = useState("");
  const [lat, setLat] = useState("16.4971");
  const [lng, setLng] = useState("80.6560");
  const [avgPrepMins, setAvgPrepMins] = useState("20");
  const [ownerPhone, setOwnerPhone] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [restRes, finRes] = await Promise.all([
        fetch("/api/admin/restaurants", { cache: "no-store" }),
        fetch("/api/admin/finance", { cache: "no-store" }).catch(() => null),
      ]);
      const data = (await restRes.json()) as {
        restaurants?: AdminRestaurant[];
        error?: string;
      };
      if (!restRes.ok) {
        setError(data.error ?? "Failed to load restaurants.");
        return;
      }
      setRestaurants(data.restaurants ?? []);

      if (finRes && finRes.ok) {
        setKpis((await finRes.json()) as FinanceKpiSnapshot);
      }
    } catch {
      setError("Could not reach /api/admin/restaurants.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const closeAddModal = useCallback(() => {
    if (submitting) return;
    setModalOpen(false);
    setOwnerPhone("");
    setFormError(null);
  }, [submitting]);

  useEffect(() => {
    if (!modalOpen) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        closeAddModal();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [modalOpen, closeAddModal]);

  const filteredRestaurants = useMemo(() => {
    const q = search.trim().toLowerCase();
    return restaurants.filter((r) => {
      if (statusFilter === "open" && !r.is_open) return false;
      if (statusFilter === "closed" && r.is_open) return false;
      if (
        q &&
        !r.name.toLowerCase().includes(q) &&
        !r.area.toLowerCase().includes(q) &&
        !(r.owner?.phone ?? "").includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [restaurants, search, statusFilter]);

  async function handleCreateRestaurant(event: React.FormEvent) {
    event.preventDefault();
    setFormError(null);

    const parsedLat = Number(lat);
    const parsedLng = Number(lng);
    const parsedPrep = Number(avgPrepMins);

    if (!Number.isFinite(parsedLat) || parsedLat < -90 || parsedLat > 90) {
      setFormError("Latitude must be between -90 and 90.");
      return;
    }
    if (!Number.isFinite(parsedLng) || parsedLng < -180 || parsedLng > 180) {
      setFormError("Longitude must be between -180 and 180.");
      return;
    }
    if (!Number.isInteger(parsedPrep) || parsedPrep < 5 || parsedPrep > 120) {
      setFormError("Avg prep mins must be an integer between 5 and 120.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/admin/restaurants", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          area: area.trim(),
          address: address.trim(),
          lat: parsedLat,
          lng: parsedLng,
          avg_prep_mins: parsedPrep,
          owner_phone: ownerPhone.trim(),
        }),
      });

      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setFormError(data.error ?? "Failed to create restaurant.");
        return;
      }

      setName("");
      setArea("");
      setAddress("");
      setOwnerPhone("");
      setFormError(null);
      setModalOpen(false);
      await loadData();
    } catch {
      setFormError("Network error creating restaurant.");
    } finally {
      setSubmitting(false);
    }
  }

  const urgentCount = kpis?.urgent_payouts.length ?? 0;

  return (
    <div className="space-y-6">
      {/* Clean Page Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-[#111827]">
            Partner Restaurants
          </h1>
          <p className="mt-0.5 text-[13px] text-[#686B78]">
            Manage Vijayawada kitchens, dine-in menus, and HMAC-signed Counter
            QR standees.
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            setFormError(null);
            setModalOpen(true);
          }}
          className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-[#00A859] px-4 text-[13px] font-bold text-white transition-colors hover:bg-[#008F4C]"
        >
          <Plus className="size-4" />
          <span>Add Restaurant</span>
        </button>
      </div>

      {/* Top 4 KPI Row */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-2xl border border-[#EAECEF] bg-white p-4">
          <p className="text-[11px] font-bold tracking-wide text-[#686B78] uppercase">
            Gross Order Value
          </p>
          <p className="mt-1.5 text-2xl font-extrabold tracking-tight text-[#111827] tabular-nums">
            {kpis ? formatINR(kpis.reconciliation.total_inflow_paise) : "—"}
          </p>
          <p className="mt-0.5 text-[11px] text-[#686B78]">Today (IST)</p>
        </div>

        <div className="rounded-2xl border border-[#EAECEF] bg-white p-4">
          <p className="text-[11px] font-bold tracking-wide text-[#686B78] uppercase">
            Active Escrow Locked
          </p>
          <p className="mt-1.5 text-2xl font-extrabold tracking-tight text-[#111827] tabular-nums">
            {kpis
              ? formatINR(kpis.reconciliation.active_escrow_held_paise)
              : "—"}
          </p>
          <p className="mt-0.5 text-[11px] text-[#686B78]">In-flight orders</p>
        </div>

        <div className="rounded-2xl border border-[#EAECEF] bg-white p-4">
          <p className="text-[11px] font-bold tracking-wide text-[#686B78] uppercase">
            Section 9(5) GST Ring-Fenced
          </p>
          <p className="mt-1.5 text-2xl font-extrabold tracking-tight text-[#111827] tabular-nums">
            {kpis ? formatINR(kpis.reconciliation.gst_payable_paise) : "—"}
          </p>
          <p className="mt-0.5 text-[11px] text-[#686B78]">5% Food &amp; Delivery</p>
        </div>

        <Link
          href="/admin/finance"
          prefetch={false}
          className={`rounded-2xl border bg-white p-4 transition-colors hover:bg-[#F9FAFB] ${
            urgentCount > 0 ? "border-[#FF2E7E]/40" : "border-[#EAECEF]"
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] font-bold tracking-wide text-[#686B78] uppercase">
              Pending Manual Payouts
            </p>
            {urgentCount > 0 && (
              <span className="rounded-full bg-[#FF2E7E]/10 px-2 py-0.5 text-[10px] font-extrabold text-[#FF2E7E]">
                Action
              </span>
            )}
          </div>
          <p
            className={`mt-1.5 text-2xl font-extrabold tracking-tight tabular-nums ${
              urgentCount > 0 ? "text-[#FF2E7E]" : "text-[#1BA672]"
            }`}
          >
            {urgentCount}
          </p>
          <p className="mt-0.5 text-[11px] text-[#686B78] tabular-nums">
            {kpis
              ? `${formatINR(
                  kpis.urgent_total_paise ??
                    kpis.reconciliation.restaurant_payouts_pending_paise
                )} across all dates`
              : "View Finance →"}
          </p>
        </Link>
      </div>

      {/* Filter & Search Bar */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-1.5">
          {[
            { key: "all" as const, label: `All (${restaurants.length})` },
            {
              key: "open" as const,
              label: `Open (${restaurants.filter((r) => r.is_open).length})`,
            },
            {
              key: "closed" as const,
              label: `Closed (${restaurants.filter((r) => !r.is_open).length})`,
            },
          ].map((pill) => (
            <button
              key={pill.key}
              type="button"
              onClick={() => setStatusFilter(pill.key)}
              className={`rounded-full border px-3 py-1.5 text-[12px] font-bold tabular-nums transition-colors ${
                statusFilter === pill.key
                  ? "border-[#111827] bg-[#111827] text-white"
                  : "border-[#EAECEF] bg-white text-[#111827] hover:bg-[#F4F5F7]"
              }`}
            >
              {pill.label}
            </button>
          ))}
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-[#686B78]" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search partner restaurants"
            placeholder="Search restaurant, area, or phone..."
            className="h-9 w-full rounded-xl bg-[#F4F5F7] pl-9 pr-3 text-[12px] font-medium text-[#111827] placeholder:text-[#686B78] focus:outline-none focus:ring-2 focus:ring-[#00A859]/30"
          />
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-[#D32F2F]/25 bg-[#D32F2F]/5 px-4 py-3 text-[13px] font-medium text-[#D32F2F]">
          {error}
        </div>
      )}

      {/* Restaurants Table */}
      <div className="overflow-hidden rounded-2xl border border-[#EAECEF] bg-white">
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-12 text-[13px] text-[#686B78]">
            <Loader2 className="size-4 animate-spin text-[#00A859]" />
            <span>Loading partner restaurants...</span>
          </div>
        ) : filteredRestaurants.length === 0 ? (
          <div className="flex flex-col items-center gap-2 py-12 text-center">
            <Store className="size-8 text-[#686B78]" />
            <p className="text-[14px] font-bold text-[#111827]">
              No restaurants found
            </p>
            <p className="text-[12px] text-[#686B78]">
              Try clearing your filter or add a new partner restaurant above.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead className="sticky top-0 border-b border-[#EAECEF] bg-[#F4F5F7] text-[11px] font-bold tracking-wide text-[#686B78] uppercase">
                <tr>
                  <th className="px-4 py-3">Restaurant</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Menu</th>
                  <th className="px-4 py-3">Owner</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EAECEF]">
                {filteredRestaurants.map((restaurant) => (
                  <tr key={restaurant.id} className="hover:bg-[#F9FAFB]">
                    <td className="px-4 py-3.5">
                      <p className="font-bold text-[#111827]">
                        {restaurant.name}
                      </p>
                      <p className="text-[12px] text-[#686B78]">
                        {restaurant.area} • {restaurant.avg_prep_mins} mins prep
                      </p>
                    </td>
                    <td className="px-4 py-3.5">
                      <span
                        className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                          restaurant.is_open
                            ? "bg-[#1BA672]/10 text-[#1BA672]"
                            : "bg-[#F4F5F7] text-[#686B78]"
                        }`}
                      >
                        {restaurant.is_open ? "Open" : "Closed"}
                      </span>
                    </td>
                    <td className="px-4 py-3.5 font-semibold text-[#111827] tabular-nums">
                      {restaurant.menu_item_count} items
                    </td>
                    <td className="px-4 py-3.5 text-[12px] text-[#686B78] tabular-nums">
                      {restaurant.owner ? (
                        <>
                          <p className="font-semibold text-[#111827]">
                            {restaurant.owner.full_name ?? "Merchant"}
                          </p>
                          <p>{restaurant.owner.phone}</p>
                        </>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="px-4 py-3.5 text-right">
                      <div className="inline-flex items-center gap-2">
                        <Link
                          href={`/admin/restaurants/${restaurant.id}`}
                          prefetch={false}
                          className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#EAECEF] bg-white px-2.5 text-[12px] font-bold text-[#111827] hover:bg-[#F4F5F7]"
                        >
                          <UtensilsCrossed className="size-3.5 text-[#686B78]" />
                          <span>Menu</span>
                        </Link>
                        <Link
                          href={`/admin/restaurants/${restaurant.id}/qr`}
                          prefetch={false}
                          className="inline-flex h-8 items-center gap-1 rounded-lg bg-[#00A859] px-2.5 text-[12px] font-bold text-white hover:bg-[#008F4C]"
                        >
                          <QrCode className="size-3.5" />
                          <span>QR</span>
                        </Link>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {restaurants.length > 0 && (
        <AdminRestaurantQrGrid
          restaurants={restaurants.map((r) => ({
            id: r.id,
            name: r.name,
            area: r.area,
            qr_token_version: r.qr_token_version,
          }))}
        />
      )}

      {/* Add Restaurant Modal */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
          onClick={closeAddModal}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="add-restaurant-title"
            onClick={(e) => e.stopPropagation()}
            className="max-h-[90dvh] w-full max-w-lg overflow-y-auto rounded-2xl border border-[#EAECEF] bg-white p-6"
          >
            <div className="flex items-start justify-between gap-2 border-b border-[#EAECEF] pb-3">
              <div>
                <h2
                  id="add-restaurant-title"
                  className="text-[18px] font-extrabold tracking-tight text-[#111827]"
                >
                  Add Partner Restaurant
                </h2>
                <p className="mt-0.5 text-[12px] text-[#686B78]">
                  Generates an HMAC-signed Counter QR token automatically.
                </p>
              </div>
              <button
                type="button"
                disabled={submitting}
                onClick={closeAddModal}
                aria-label="Close modal"
                className="rounded-full p-1.5 text-[#686B78] hover:bg-[#F4F5F7] disabled:opacity-50"
              >
                <X className="size-4" />
              </button>
            </div>

            <form className="mt-4 space-y-3" onSubmit={handleCreateRestaurant}>
              {formError && (
                <div className="rounded-xl border border-[#D32F2F]/25 bg-[#D32F2F]/5 p-2.5 text-[12px] font-medium text-[#D32F2F]">
                  {formError}
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1 sm:col-span-2">
                  <label
                    htmlFor="add-rest-name"
                    className="text-[12px] font-bold text-[#111827]"
                  >
                    Restaurant Name
                  </label>
                  <input
                    id="add-rest-name"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Sri Lakshmi Tiffin Center"
                    className="h-10 w-full rounded-xl bg-[#F4F5F7] px-3 text-[13px] font-medium text-[#111827] focus:outline-none focus:ring-2 focus:ring-[#00A859]/30"
                  />
                </div>
                <div className="space-y-1">
                  <label
                    htmlFor="add-rest-area"
                    className="text-[12px] font-bold text-[#111827]"
                  >
                    Area
                  </label>
                  <input
                    id="add-rest-area"
                    required
                    value={area}
                    onChange={(e) => setArea(e.target.value)}
                    placeholder="Benz Circle"
                    className="h-10 w-full rounded-xl bg-[#F4F5F7] px-3 text-[13px] font-medium text-[#111827] focus:outline-none focus:ring-2 focus:ring-[#00A859]/30"
                  />
                </div>
                <div className="space-y-1">
                  <label
                    htmlFor="add-rest-owner-phone"
                    className="text-[12px] font-bold text-[#111827]"
                  >
                    Owner Phone
                  </label>
                  <input
                    id="add-rest-owner-phone"
                    required
                    value={ownerPhone}
                    onChange={(e) => setOwnerPhone(e.target.value)}
                    placeholder="+919876543210"
                    className="h-10 w-full rounded-xl bg-[#F4F5F7] px-3 text-[13px] font-medium text-[#111827] tabular-nums focus:outline-none focus:ring-2 focus:ring-[#00A859]/30"
                  />
                </div>
                <div className="space-y-1 sm:col-span-2">
                  <label
                    htmlFor="add-rest-address"
                    className="text-[12px] font-bold text-[#111827]"
                  >
                    Full Address
                  </label>
                  <input
                    id="add-rest-address"
                    required
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    placeholder="MG Road, Near Benz Circle, Vijayawada"
                    className="h-10 w-full rounded-xl bg-[#F4F5F7] px-3 text-[13px] font-medium text-[#111827] focus:outline-none focus:ring-2 focus:ring-[#00A859]/30"
                  />
                </div>
                <div className="space-y-1">
                  <label
                    htmlFor="add-rest-lat"
                    className="text-[12px] font-bold text-[#111827]"
                  >
                    Latitude
                  </label>
                  <input
                    id="add-rest-lat"
                    required
                    value={lat}
                    onChange={(e) => setLat(e.target.value)}
                    placeholder="16.5062"
                    className="h-10 w-full rounded-xl bg-[#F4F5F7] px-3 text-[13px] font-medium text-[#111827] tabular-nums focus:outline-none focus:ring-2 focus:ring-[#00A859]/30"
                  />
                </div>
                <div className="space-y-1">
                  <label
                    htmlFor="add-rest-lng"
                    className="text-[12px] font-bold text-[#111827]"
                  >
                    Longitude
                  </label>
                  <input
                    id="add-rest-lng"
                    required
                    value={lng}
                    onChange={(e) => setLng(e.target.value)}
                    placeholder="80.6480"
                    className="h-10 w-full rounded-xl bg-[#F4F5F7] px-3 text-[13px] font-medium text-[#111827] tabular-nums focus:outline-none focus:ring-2 focus:ring-[#00A859]/30"
                  />
                </div>
                <div className="space-y-1">
                  <label
                    htmlFor="add-rest-prep"
                    className="text-[12px] font-bold text-[#111827]"
                  >
                    Avg Prep (mins)
                  </label>
                  <input
                    id="add-rest-prep"
                    type="number"
                    min={5}
                    max={120}
                    required
                    value={avgPrepMins}
                    onChange={(e) => setAvgPrepMins(e.target.value)}
                    placeholder="20"
                    className="h-10 w-full rounded-xl bg-[#F4F5F7] px-3 text-[13px] font-medium text-[#111827] tabular-nums focus:outline-none focus:ring-2 focus:ring-[#00A859]/30"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-3">
                <button
                  type="button"
                  onClick={closeAddModal}
                  disabled={submitting}
                  className="h-10 rounded-xl border border-[#EAECEF] bg-white px-4 text-[13px] font-semibold text-[#111827] hover:bg-[#F4F5F7]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="inline-flex h-10 items-center rounded-xl bg-[#00A859] px-5 text-[13px] font-bold text-white hover:bg-[#008F4C] disabled:opacity-50"
                >
                  {submitting ? (
                    <>
                      <Loader2 className="mr-1.5 size-4 animate-spin" />
                      Creating...
                    </>
                  ) : (
                    "Create Restaurant"
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
