"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  Check,
  Loader2,
  Pencil,
  Plus,
  QrCode,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { ConfirmActionModal } from "@/components/admin/ConfirmActionModal";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { formatINR, paiseToRupees, rupeesToPaise } from "@/lib/money";
import {
  DEFAULT_WEEKLY_OPENING_HOURS_IST,
  IST_DAY_KEYS,
  IST_DAY_LABELS,
  parseHhmmToMinutes,
  type IstDayKey,
  type IstTimeWindow,
  type RestaurantOpeningHoursIst,
} from "@/lib/restaurant-hours";

function buildWeeklyHoursState(
  schedule?: RestaurantOpeningHoursIst | null
): Record<IstDayKey, IstTimeWindow[]> {
  if (!schedule) {
    return {
      mon: DEFAULT_WEEKLY_OPENING_HOURS_IST.mon.map((w) => ({ ...w })),
      tue: DEFAULT_WEEKLY_OPENING_HOURS_IST.tue.map((w) => ({ ...w })),
      wed: DEFAULT_WEEKLY_OPENING_HOURS_IST.wed.map((w) => ({ ...w })),
      thu: DEFAULT_WEEKLY_OPENING_HOURS_IST.thu.map((w) => ({ ...w })),
      fri: DEFAULT_WEEKLY_OPENING_HOURS_IST.fri.map((w) => ({ ...w })),
      sat: DEFAULT_WEEKLY_OPENING_HOURS_IST.sat.map((w) => ({ ...w })),
      sun: DEFAULT_WEEKLY_OPENING_HOURS_IST.sun.map((w) => ({ ...w })),
    };
  }
  return {
    mon: (schedule.mon ?? []).map((w) => ({ open: w.open, close: w.close })),
    tue: (schedule.tue ?? []).map((w) => ({ open: w.open, close: w.close })),
    wed: (schedule.wed ?? []).map((w) => ({ open: w.open, close: w.close })),
    thu: (schedule.thu ?? []).map((w) => ({ open: w.open, close: w.close })),
    fri: (schedule.fri ?? []).map((w) => ({ open: w.open, close: w.close })),
    sat: (schedule.sat ?? []).map((w) => ({ open: w.open, close: w.close })),
    sun: (schedule.sun ?? []).map((w) => ({ open: w.open, close: w.close })),
  };
}

interface RestaurantDetail {
  id: string;
  name: string;
  area: string;
  address: string;
  lat: number;
  lng: number;
  pg_beneficiary_id: string | null;
  qr_token_version?: number;
  payu_child_merchant_key?: string | null;
  payout_account_holder?: string | null;
  payout_upi_id?: string | null;
  payout_bank_last4?: string | null;
  payout_ifsc?: string | null;
  settlement_mode?: "ledger_manual" | "payu_split";
  is_open: boolean;
  opening_hours_ist?: RestaurantOpeningHoursIst | null;
  avg_prep_mins: number;
}

interface MenuItem {
  id: string;
  restaurant_id: string;
  name: string;
  category: string;
  is_veg: boolean;
  dine_in_price_paise: number;
  is_available: boolean;
  menu_proof_photo_url: string | null;
}

type ConfirmTarget =
  | { kind: "REGENERATE_QR" }
  | { kind: "DELETE_ITEM"; item: MenuItem };

export function RestaurantManager({ restaurantId }: { restaurantId: string }) {
  const [restaurant, setRestaurant] = useState<RestaurantDetail | null>(null);
  const [items, setItems] = useState<MenuItem[]>([]);
  const [menuSearch, setMenuSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Restaurant editor fields
  const [rName, setRName] = useState("");
  const [rArea, setRArea] = useState("");
  const [rAddress, setRAddress] = useState("");
  const [rLat, setRLat] = useState("");
  const [rLng, setRLng] = useState("");
  const [rPrep, setRPrep] = useState("20");
  const [rOpen, setROpen] = useState(true);
  const [useCustomHours, setUseCustomHours] = useState(false);
  const [weeklyHours, setWeeklyHours] = useState<
    Record<IstDayKey, IstTimeWindow[]>
  >(() => buildWeeklyHoursState(null));
  const [pHolder, setPHolder] = useState("");
  const [pUpi, setPUpi] = useState("");
  const [pBankAcct, setPBankAcct] = useState("");
  const [pIfsc, setPIfsc] = useState("");
  const [pChildKey, setPChildKey] = useState("");
  const [pMode, setPMode] = useState<"ledger_manual" | "payu_split">("ledger_manual");
  const [payuSplitServerEnabled, setPayuSplitServerEnabled] = useState(false);
  const [savingRest, setSavingRest] = useState(false);
  const [regeneratingQr, setRegeneratingQr] = useState(false);

  // Add menu item fields
  const [itemName, setItemName] = useState("");
  const [itemCategory, setItemCategory] = useState("Tiffins");
  const [itemPriceRupees, setItemPriceRupees] = useState("");
  const [itemIsVeg, setItemIsVeg] = useState(true);
  const [itemPhotoUrl, setItemPhotoUrl] = useState("");
  const [addingItem, setAddingItem] = useState(false);

  // Inline edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editCategory, setEditCategory] = useState("");
  const [editPriceRupees, setEditPriceRupees] = useState("");
  const [editIsVeg, setEditIsVeg] = useState(true);

  // Confirmation modal state
  const [confirmTarget, setConfirmTarget] = useState<ConfirmTarget | null>(null);
  const [confirmSubmitting, setConfirmSubmitting] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [restRes, menuRes] = await Promise.all([
        fetch(`/api/admin/restaurants/${restaurantId}`, { cache: "no-store" }),
        fetch(`/api/admin/restaurants/${restaurantId}/menu`, {
          cache: "no-store",
        }),
      ]);

      const restData = (await restRes.json()) as {
        restaurant?: RestaurantDetail;
        payu_split_server_enabled?: boolean;
        error?: string;
      };
      if (!restRes.ok || !restData.restaurant) {
        setError(restData.error ?? "Restaurant not found.");
        return;
      }
      setPayuSplitServerEnabled(Boolean(restData.payu_split_server_enabled));

      const menuData = (await menuRes.json()) as {
        items?: MenuItem[];
        error?: string;
      };

      const r = restData.restaurant;
      setRestaurant(r);
      setRName(r.name);
      setRArea(r.area);
      setRAddress(r.address);
      setRLat(String(r.lat));
      setRLng(String(r.lng));
      setRPrep(String(r.avg_prep_mins));
      setROpen(r.is_open);
      setUseCustomHours(Boolean(r.opening_hours_ist));
      setWeeklyHours(buildWeeklyHoursState(r.opening_hours_ist));
      setPHolder(r.payout_account_holder ?? "");
      setPUpi(r.payout_upi_id ?? "");
      setPIfsc(r.payout_ifsc ?? "");
      setPChildKey(r.payu_child_merchant_key ?? "");
      setPMode(r.settlement_mode === "payu_split" ? "payu_split" : "ledger_manual");
      setPBankAcct("");

      setItems(menuData.items ?? []);
    } catch {
      setError("Failed to load restaurant data.");
    } finally {
      setLoading(false);
    }
  }, [restaurantId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const filteredItems = useMemo(() => {
    const q = menuSearch.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (item) =>
        item.name.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q)
    );
  }, [items, menuSearch]);

  async function handleSaveRestaurant(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setNotice(null);

    const parsedLat = Number(rLat);
    const parsedLng = Number(rLng);
    const parsedPrep = Number(rPrep);
    if (!Number.isFinite(parsedLat) || !Number.isFinite(parsedLng)) {
      setError("Coordinates must be valid numbers.");
      return;
    }

    if (useCustomHours) {
      for (const day of IST_DAY_KEYS) {
        for (const slot of weeklyHours[day]) {
          const openMins = parseHhmmToMinutes(slot.open);
          const closeMins = parseHhmmToMinutes(slot.close);
          if (openMins === null || closeMins === null || openMins >= closeMins) {
            setError(
              `${IST_DAY_LABELS[day]}: Close time must be later than open time (IST HH:MM).`
            );
            return;
          }
        }
      }
    }

    setSavingRest(true);
    try {
      const res = await fetch(`/api/admin/restaurants/${restaurantId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: rName.trim(),
          area: rArea.trim(),
          address: rAddress.trim(),
          lat: parsedLat,
          lng: parsedLng,
          avg_prep_mins: parsedPrep,
          is_open: rOpen,
          opening_hours_ist: useCustomHours ? weeklyHours : null,
          payout_account_holder: pHolder.trim() || null,
          payout_upi_id: pUpi.trim() || null,
          payout_ifsc: pIfsc.trim() ? pIfsc.trim().toUpperCase() : null,
          payu_child_merchant_key: pChildKey.trim() || null,
          settlement_mode: pMode,
          ...(pBankAcct.trim() ? { payout_bank_account: pBankAcct.trim() } : {}),
        }),
      });
      const data = (await res.json()) as {
        restaurant?: RestaurantDetail;
        error?: string;
      };
      if (!res.ok || !data.restaurant) {
        setError(data.error ?? "Failed to update restaurant.");
        return;
      }
      setRestaurant(data.restaurant);
      setUseCustomHours(Boolean(data.restaurant.opening_hours_ist));
      setWeeklyHours(buildWeeklyHoursState(data.restaurant.opening_hours_ist));
      setPBankAcct("");
      setNotice("Restaurant details, IST hours & payout settings saved.");
    } catch {
      setError("Network error saving restaurant.");
    } finally {
      setSavingRest(false);
    }
  }

  async function executeRegenerateQr() {
    setError(null);
    setNotice(null);
    setConfirmError(null);
    setConfirmSubmitting(true);
    setRegeneratingQr(true);
    try {
      const res = await fetch(`/api/admin/restaurants/${restaurantId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ regenerate_qr: true, rotate_pickup_qr: true }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setConfirmError(data.error ?? "Failed to regenerate Counter QR.");
        return;
      }
      setConfirmTarget(null);
      setNotice("Counter QR rotated. Previous standee QR is now revoked.");
    } catch {
      setConfirmError("Network error regenerating QR.");
    } finally {
      setConfirmSubmitting(false);
      setRegeneratingQr(false);
    }
  }

  async function handleAddMenuItem(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setNotice(null);

    let pricePaise: number;
    try {
      pricePaise = rupeesToPaise(itemPriceRupees);
      if (pricePaise <= 0) {
        setError("Dine-in price must be greater than ₹0.00.");
        return;
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Enter a valid rupee price (up to 2 decimal places)."
      );
      return;
    }

    setAddingItem(true);
    try {
      const res = await fetch(`/api/admin/restaurants/${restaurantId}/menu`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: itemName.trim(),
          category: itemCategory.trim(),
          is_veg: itemIsVeg,
          dine_in_price_paise: pricePaise,
          menu_proof_photo_url: itemPhotoUrl.trim() || null,
        }),
      });
      const data = (await res.json()) as { item?: MenuItem; error?: string };
      if (!res.ok || !data.item) {
        setError(data.error ?? "Failed to add menu item.");
        return;
      }
      setItems((prev) => [...prev, data.item!]);
      setItemName("");
      setItemPriceRupees("");
      setItemPhotoUrl("");
      setNotice(
        `Added "${data.item.name}" at ${formatINR(data.item.dine_in_price_paise)}.`
      );
    } catch {
      setError("Network error adding menu item.");
    } finally {
      setAddingItem(false);
    }
  }

  async function handleToggleAvailable(item: MenuItem) {
    setError(null);
    try {
      const res = await fetch(`/api/admin/menu/${item.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ is_available: !item.is_available }),
      });
      const data = (await res.json()) as { item?: MenuItem; error?: string };
      if (!res.ok || !data.item) {
        setError(data.error ?? "Failed to update stock status.");
        return;
      }
      setItems((prev) =>
        prev.map((row) => (row.id === item.id ? data.item! : row))
      );
    } catch {
      setError("Network error toggling availability.");
    }
  }

  async function handleSaveEdit(itemId: string) {
    setError(null);
    let pricePaise: number;
    try {
      pricePaise = rupeesToPaise(editPriceRupees);
      if (pricePaise <= 0) {
        setError("Dine-in price must be greater than ₹0.00.");
        return;
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Invalid rupee amount.");
      return;
    }

    try {
      const res = await fetch(`/api/admin/menu/${itemId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: editName.trim(),
          category: editCategory.trim(),
          is_veg: editIsVeg,
          dine_in_price_paise: pricePaise,
        }),
      });
      const data = (await res.json()) as { item?: MenuItem; error?: string };
      if (!res.ok || !data.item) {
        setError(data.error ?? "Failed to save item changes.");
        return;
      }
      setItems((prev) =>
        prev.map((row) => (row.id === itemId ? data.item! : row))
      );
      setEditingId(null);
    } catch {
      setError("Network error updating item.");
    }
  }

  async function executeDeleteItem(item: MenuItem) {
    setError(null);
    setConfirmError(null);
    setConfirmSubmitting(true);
    try {
      const res = await fetch(`/api/admin/menu/${item.id}`, {
        method: "DELETE",
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setConfirmError(data.error ?? "Failed to delete item.");
        return;
      }
      setItems((prev) => prev.filter((row) => row.id !== item.id));
      setConfirmTarget(null);
      setNotice(`Deleted "${item.name}" from menu.`);
    } catch {
      setConfirmError("Network error deleting item.");
    } finally {
      setConfirmSubmitting(false);
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center gap-2 rounded-2xl border border-[#EAECEF] bg-white py-16 text-[13px] font-medium text-[#686B78]">
        <Loader2 className="size-4 animate-spin text-[#00A859]" />
        <span>Loading restaurant &amp; dine-in menu...</span>
      </div>
    );
  }

  if (!restaurant) {
    return (
      <Card className="border-[#D32F2F]/30 bg-white">
        <CardContent className="py-10 text-center text-sm text-[#D32F2F]">
          {error ?? "Restaurant not found."}
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      {error && (
        <div className="rounded-xl border border-[#D32F2F]/25 bg-[#D32F2F]/5 p-3 text-[13px] font-medium text-[#D32F2F]">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-xl border border-[#00A859]/25 bg-[#00A859]/10 p-3 text-[13px] font-semibold text-[#008F4C]">
          {notice}
        </div>
      )}

      {/* Restaurant Settings Card */}
      <Card className="border-[#EAECEF] bg-white shadow-none">
        <CardHeader className="flex flex-wrap items-start justify-between gap-3 sm:flex-row">
          <div>
            <CardTitle className="text-xl font-extrabold tracking-tight text-[#111827]">
              {restaurant.name}
            </CardTitle>
            <CardDescription className="text-xs text-[#686B78]">
              Beneficiary: {restaurant.pg_beneficiary_id ?? "Pending"}
            </CardDescription>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link
              href={`/admin/restaurants/${restaurant.id}/qr`}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#00A859] px-3 text-xs font-bold text-white transition-colors hover:bg-[#008F4C]"
            >
              <QrCode className="size-4" />
              <span>Counter QR Standee</span>
            </Link>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={regeneratingQr}
              onClick={() => {
                setConfirmError(null);
                setConfirmTarget({ kind: "REGENERATE_QR" });
              }}
              className="h-9 gap-1.5 rounded-xl border-[#EAECEF] text-xs font-bold text-[#111827] hover:bg-[#F4F5F7]"
            >
              <RefreshCw
                className={`size-3.5 ${regeneratingQr ? "animate-spin" : ""}`}
              />
              <span>Regenerate QR</span>
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          <form
            className="grid grid-cols-1 gap-3 sm:grid-cols-3"
            onSubmit={handleSaveRestaurant}
          >
            <div className="space-y-1.5 sm:col-span-2">
              <Label
                htmlFor="edit-rest-name"
                className="text-[12px] font-bold text-[#111827]"
              >
                Restaurant Name
              </Label>
              <Input
                id="edit-rest-name"
                value={rName}
                onChange={(e) => setRName(e.target.value)}
                placeholder="Sri Lakshmi Tiffin Center"
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label
                htmlFor="edit-rest-area"
                className="text-[12px] font-bold text-[#111827]"
              >
                Area
              </Label>
              <Input
                id="edit-rest-area"
                value={rArea}
                onChange={(e) => setRArea(e.target.value)}
                placeholder="Benz Circle"
                required
              />
            </div>
            <div className="space-y-1.5 sm:col-span-3">
              <Label
                htmlFor="edit-rest-address"
                className="text-[12px] font-bold text-[#111827]"
              >
                Address
              </Label>
              <Input
                id="edit-rest-address"
                value={rAddress}
                onChange={(e) => setRAddress(e.target.value)}
                placeholder="MG Road, Near Benz Circle, Vijayawada"
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label
                htmlFor="edit-rest-lat"
                className="text-[12px] font-bold text-[#111827]"
              >
                Latitude
              </Label>
              <Input
                id="edit-rest-lat"
                value={rLat}
                onChange={(e) => setRLat(e.target.value)}
                placeholder="16.5062"
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label
                htmlFor="edit-rest-lng"
                className="text-[12px] font-bold text-[#111827]"
              >
                Longitude
              </Label>
              <Input
                id="edit-rest-lng"
                value={rLng}
                onChange={(e) => setRLng(e.target.value)}
                placeholder="80.6480"
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label
                htmlFor="edit-rest-prep"
                className="text-[12px] font-bold text-[#111827]"
              >
                Avg Prep (mins)
              </Label>
              <Input
                id="edit-rest-prep"
                type="number"
                min={5}
                max={120}
                value={rPrep}
                onChange={(e) => setRPrep(e.target.value)}
                placeholder="20"
                required
              />
            </div>
            <div className="border-t border-[#EAECEF] pt-3 sm:col-span-3">
              <p className="mb-2 text-xs font-extrabold text-[#111827]">
                Payout &amp; Split Config (Pickup QR v{restaurant.qr_token_version ?? 1})
              </p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="space-y-1">
                  <Label htmlFor="edit-payout-holder" className="text-[11px] font-bold text-[#686B78]">
                    Account Holder
                  </Label>
                  <Input
                    id="edit-payout-holder"
                    value={pHolder}
                    onChange={(e) => setPHolder(e.target.value)}
                    placeholder="Kitchen Legal Name"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="edit-payout-upi" className="text-[11px] font-bold text-[#686B78]">
                    Payout UPI ID
                  </Label>
                  <Input
                    id="edit-payout-upi"
                    value={pUpi}
                    onChange={(e) => setPUpi(e.target.value)}
                    placeholder="kitchen@okaxis"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="edit-payout-mode" className="text-[11px] font-bold text-[#686B78]">
                    Settlement Mode
                  </Label>
                  <select
                    id="edit-payout-mode"
                    value={pMode}
                    onChange={(e) =>
                      setPMode(e.target.value === "payu_split" ? "payu_split" : "ledger_manual")
                    }
                    className="h-9 w-full rounded-md border border-[#EAECEF] bg-white px-2.5 text-xs font-semibold text-[#111827]"
                  >
                    <option value="ledger_manual">Ledger Manual (UTR)</option>
                    <option
                      value="payu_split"
                      disabled={
                        !payuSplitServerEnabled || pChildKey.trim().length < 4
                      }
                    >
                      PayU Split Settlement
                    </option>
                  </select>
                  {(!payuSplitServerEnabled || pChildKey.trim().length < 4) && (
                    <p className="text-[10px] text-[#686B78]">
                      {!payuSplitServerEnabled
                        ? "PayU Split is disabled server-side; defaults to manual UTR settlement."
                        : "Enter a verified PayU child merchant key to enable PayU Split."}
                    </p>
                  )}
                </div>
                <div className="space-y-1">
                  <Label htmlFor="edit-payout-bank" className="text-[11px] font-bold text-[#686B78]">
                    Bank Account {restaurant.payout_bank_last4 ? `(saved XXXX${restaurant.payout_bank_last4})` : "(optional)"}
                  </Label>
                  <Input
                    id="edit-payout-bank"
                    value={pBankAcct}
                    onChange={(e) => setPBankAcct(e.target.value.replace(/\D/g, ""))}
                    placeholder="Enter new 9–18 digits to update"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="edit-payout-ifsc" className="text-[11px] font-bold text-[#686B78]">
                    IFSC Code
                  </Label>
                  <Input
                    id="edit-payout-ifsc"
                    value={pIfsc}
                    onChange={(e) => setPIfsc(e.target.value.toUpperCase())}
                    placeholder="HDFC0001234"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="edit-payu-child" className="text-[11px] font-bold text-[#686B78]">
                    PayU Child Merchant Key
                  </Label>
                  <Input
                    id="edit-payu-child"
                    value={pChildKey}
                    onChange={(e) => setPChildKey(e.target.value)}
                    placeholder="Optional (for PayU Split)"
                  />
                </div>
              </div>
            </div>
            <div className="space-y-3 border-t border-[#EAECEF] pt-3 sm:col-span-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-extrabold text-[#111827]">
                    Opening Hours (IST — Asia/Kolkata)
                  </p>
                  <p className="text-[11px] text-[#686B78]">
                    Leave unchecked to follow global Food Direct hours only.
                  </p>
                </div>
                <label
                  htmlFor="edit-rest-custom-hours"
                  className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-[#111827]"
                >
                  <input
                    id="edit-rest-custom-hours"
                    type="checkbox"
                    checked={useCustomHours}
                    onChange={(e) => setUseCustomHours(e.target.checked)}
                    className="size-4 accent-[#00A859]"
                  />
                  <span>Use custom weekly IST opening hours</span>
                </label>
              </div>

              {useCustomHours && (
                <div className="space-y-2 rounded-xl border border-[#EAECEF] bg-[#F4F5F7]/60 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
                    <span className="text-[11px] font-semibold text-[#686B78]">
                      All times are 24-hour IST (e.g. 16:30 – 21:00). Close time is exclusive.
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        const monCopy = weeklyHours.mon.map((w) => ({ ...w }));
                        setWeeklyHours({
                          mon: monCopy.map((w) => ({ ...w })),
                          tue: monCopy.map((w) => ({ ...w })),
                          wed: monCopy.map((w) => ({ ...w })),
                          thu: monCopy.map((w) => ({ ...w })),
                          fri: monCopy.map((w) => ({ ...w })),
                          sat: monCopy.map((w) => ({ ...w })),
                          sun: monCopy.map((w) => ({ ...w })),
                        });
                      }}
                      className="h-7 rounded-lg border-[#EAECEF] bg-white px-2.5 text-[11px] font-bold text-[#111827]"
                    >
                      Copy Mon to all days
                    </Button>
                  </div>

                  {IST_DAY_KEYS.map((day) => {
                    const slots = weeklyHours[day];
                    const isClosed = slots.length === 0;
                    return (
                      <div
                        key={day}
                        className="flex flex-col gap-2 rounded-lg bg-white px-3 py-2 sm:flex-row sm:items-start sm:justify-between"
                      >
                        <div className="flex w-28 shrink-0 items-center justify-between gap-2 pt-1 sm:justify-start">
                          <span className="w-9 text-xs font-extrabold text-[#111827]">
                            {IST_DAY_LABELS[day]}
                          </span>
                          <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-semibold text-[#686B78]">
                            <input
                              type="checkbox"
                              checked={isClosed}
                              onChange={(e) => {
                                const closed = e.target.checked;
                                setWeeklyHours((prev) => ({
                                  ...prev,
                                  [day]: closed
                                    ? []
                                    : [{ open: "07:00", close: "22:30" }],
                                }));
                              }}
                              className="size-3.5 accent-[#111827]"
                            />
                            <span>Closed</span>
                          </label>
                        </div>

                        <div className="flex flex-1 flex-col gap-1.5">
                          {isClosed ? (
                            <span className="pt-1 text-xs font-medium text-[#686B78]">
                              Closed all day
                            </span>
                          ) : (
                            slots.map((slot, idx) => (
                              <div
                                key={`${day}-${idx}`}
                                className="flex flex-wrap items-center gap-2"
                              >
                                <input
                                  type="time"
                                  aria-label={`${IST_DAY_LABELS[day]} open time ${idx + 1}`}
                                  value={slot.open}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    setWeeklyHours((prev) => ({
                                      ...prev,
                                      [day]: prev[day].map((s, i) =>
                                        i === idx ? { ...s, open: val } : s
                                      ),
                                    }));
                                  }}
                                  className="h-8 rounded-md border border-[#EAECEF] bg-white px-2 text-xs font-semibold text-[#111827] tabular-nums"
                                />
                                <span className="text-xs text-[#686B78]">to</span>
                                <input
                                  type="time"
                                  aria-label={`${IST_DAY_LABELS[day]} close time ${idx + 1}`}
                                  value={slot.close}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    setWeeklyHours((prev) => ({
                                      ...prev,
                                      [day]: prev[day].map((s, i) =>
                                        i === idx ? { ...s, close: val } : s
                                      ),
                                    }));
                                  }}
                                  className="h-8 rounded-md border border-[#EAECEF] bg-white px-2 text-xs font-semibold text-[#111827] tabular-nums"
                                />
                                {slots.length > 1 && (
                                  <button
                                    type="button"
                                    aria-label={`Remove slot ${idx + 1} for ${IST_DAY_LABELS[day]}`}
                                    onClick={() =>
                                      setWeeklyHours((prev) => ({
                                        ...prev,
                                        [day]: prev[day].filter(
                                          (_, i) => i !== idx
                                        ),
                                      }))
                                    }
                                    className="inline-flex size-7 items-center justify-center rounded-md border border-[#EAECEF] text-[#686B78] hover:bg-[#F4F5F7] hover:text-[#D32F2F]"
                                  >
                                    <X className="size-3.5" />
                                  </button>
                                )}
                                {idx === slots.length - 1 && slots.length < 3 && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setWeeklyHours((prev) => ({
                                        ...prev,
                                        [day]: [
                                          ...prev[day],
                                          { open: "16:30", close: "21:00" },
                                        ],
                                      }))
                                    }
                                    className="rounded-md border border-[#EAECEF] px-2 py-1 text-[11px] font-bold text-[#008F4C] hover:bg-[#00A859]/10"
                                  >
                                    + Split
                                  </button>
                                )}
                              </div>
                            ))
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 pt-1 sm:col-span-3">
              <label
                htmlFor="edit-rest-open"
                className="inline-flex cursor-pointer items-center gap-2 text-sm font-semibold text-[#111827]"
              >
                <input
                  id="edit-rest-open"
                  type="checkbox"
                  checked={rOpen}
                  onChange={(e) => setROpen(e.target.checked)}
                  className="size-4 accent-[#00A859]"
                />
                <span>
                  Manual Override: Restaurant is Open (uncheck to close immediately for rain/sold-out)
                </span>
              </label>
              <Button
                type="submit"
                disabled={savingRest}
                className="rounded-xl bg-[#111827] text-white hover:bg-[#111827]/90"
              >
                {savingRest ? "Saving..." : "Save Restaurant"}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {/* Verified Dine-In Menu Manager */}
      <Card className="border-[#EAECEF] bg-white shadow-none">
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="text-lg font-extrabold text-[#111827]">
              Verified Dine-In Menu ({items.length})
            </CardTitle>
            <CardDescription className="text-xs text-[#686B78]">
              Enter Rupee amounts (e.g. 180.50); converted strictly via{" "}
              <code className="rounded bg-[#F4F5F7] px-1 font-mono text-[#111827]">
                rupeesToPaise
              </code>{" "}
              and stored as integer paise.
            </CardDescription>
          </div>
          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-[#686B78]" />
            <input
              type="text"
              value={menuSearch}
              onChange={(e) => setMenuSearch(e.target.value)}
              aria-label="Search menu items"
              placeholder="Search dishes or categories..."
              className="h-9 w-full rounded-xl bg-[#F4F5F7] pl-9 pr-3 text-[12px] font-medium text-[#111827] placeholder:text-[#686B78] focus:outline-none focus:ring-2 focus:ring-[#00A859]/30"
            />
          </div>
        </CardHeader>
        <CardContent className="space-y-5">
          {/* Add Item Form */}
          <form
            className="grid grid-cols-1 gap-3 rounded-xl border border-[#EAECEF] bg-[#F4F5F7] p-4 sm:grid-cols-6"
            onSubmit={handleAddMenuItem}
          >
            <div className="space-y-1 sm:col-span-2">
              <Label
                htmlFor="new-item-name"
                className="text-[12px] font-bold text-[#111827]"
              >
                Item Name
              </Label>
              <Input
                id="new-item-name"
                required
                value={itemName}
                onChange={(e) => setItemName(e.target.value)}
                placeholder="Masala Dosa"
                className="bg-white"
              />
            </div>
            <div className="space-y-1 sm:col-span-1">
              <Label
                htmlFor="new-item-cat"
                className="text-[12px] font-bold text-[#111827]"
              >
                Category
              </Label>
              <Input
                id="new-item-cat"
                required
                value={itemCategory}
                onChange={(e) => setItemCategory(e.target.value)}
                placeholder="Tiffins"
                className="bg-white"
              />
            </div>
            <div className="space-y-1 sm:col-span-1">
              <Label
                htmlFor="new-item-price"
                className="text-[12px] font-bold text-[#111827]"
              >
                Price (₹)
              </Label>
              <Input
                id="new-item-price"
                required
                inputMode="decimal"
                value={itemPriceRupees}
                onChange={(e) => setItemPriceRupees(e.target.value)}
                placeholder="75.00"
                className="bg-white"
              />
            </div>
            <div className="space-y-1 sm:col-span-1">
              <Label className="text-[12px] font-bold text-[#111827]">
                Type
              </Label>
              <Button
                type="button"
                variant="outline"
                onClick={() => setItemIsVeg((v) => !v)}
                className={`h-9 w-full bg-white text-xs font-semibold ${
                  itemIsVeg
                    ? "border-[#00A859]/40 text-[#008F4C]"
                    : "border-[#D32F2F]/40 text-[#D32F2F]"
                }`}
              >
                {itemIsVeg ? "● Veg" : "● Non-Veg"}
              </Button>
            </div>
            <div className="flex items-end sm:col-span-1">
              <Button
                type="submit"
                disabled={addingItem}
                className="h-9 w-full gap-1 bg-[#00A859] font-bold text-white hover:bg-[#008F4C]"
              >
                <Plus className="size-4" />
                <span>Add</span>
              </Button>
            </div>
            <div className="space-y-1 sm:col-span-6">
              <Label
                htmlFor="new-item-photo"
                className="text-[12px] font-bold text-[#111827]"
              >
                Menu Proof Photo URL (optional)
              </Label>
              <Input
                id="new-item-photo"
                type="url"
                value={itemPhotoUrl}
                onChange={(e) => setItemPhotoUrl(e.target.value)}
                placeholder="https://..."
                className="bg-white"
              />
            </div>
          </form>

          <Separator className="bg-[#EAECEF]" />

          {/* Menu Items List */}
          {items.length === 0 ? (
            <p className="py-6 text-center text-sm text-[#686B78]">
              No menu items yet. Add the first dine-in dish above.
            </p>
          ) : filteredItems.length === 0 ? (
            <p className="py-6 text-center text-sm text-[#686B78]">
              No menu items match &ldquo;{menuSearch.trim()}&rdquo;.
            </p>
          ) : (
            <div className="space-y-2">
              {filteredItems.map((item) => {
                const isEditing = editingId === item.id;
                return (
                  <div
                    key={item.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#EAECEF] bg-white p-3"
                  >
                    {isEditing ? (
                      <div className="flex flex-1 flex-wrap items-center gap-2">
                        <Input
                          aria-label="Edit item name"
                          placeholder="Dish name"
                          value={editName}
                          onChange={(e) => setEditName(e.target.value)}
                          className="h-8 min-w-36 flex-1"
                        />
                        <Input
                          aria-label="Edit item category"
                          placeholder="Category"
                          value={editCategory}
                          onChange={(e) => setEditCategory(e.target.value)}
                          className="h-8 w-28"
                        />
                        <Input
                          aria-label="Edit item price in rupees"
                          placeholder="0.00"
                          value={editPriceRupees}
                          onChange={(e) => setEditPriceRupees(e.target.value)}
                          inputMode="decimal"
                          className="h-8 w-24"
                        />
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={() => setEditIsVeg((v) => !v)}
                        >
                          {editIsVeg ? "Veg" : "Non-Veg"}
                        </Button>
                        <Button
                          type="button"
                          size="icon-sm"
                          onClick={() => void handleSaveEdit(item.id)}
                          aria-label="Save item"
                          className="bg-[#00A859] text-white hover:bg-[#008F4C]"
                        >
                          <Check className="size-4" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          onClick={() => setEditingId(null)}
                          aria-label="Cancel edit"
                        >
                          <X className="size-4" />
                        </Button>
                      </div>
                    ) : (
                      <>
                        <div className="min-w-44 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`inline-block size-2.5 shrink-0 rounded-full ${
                                item.is_veg ? "bg-[#00A859]" : "bg-[#D32F2F]"
                              }`}
                              title={
                                item.is_veg ? "Vegetarian" : "Non-Vegetarian"
                              }
                            />
                            <span className="text-sm font-bold text-[#111827]">
                              {item.name}
                            </span>
                            <Badge
                              variant="outline"
                              className="border-[#EAECEF] text-[10px] text-[#686B78]"
                            >
                              {item.category}
                            </Badge>
                          </div>
                          <p className="mt-0.5 text-xs font-extrabold text-[#111827] tabular-nums">
                            {formatINR(item.dine_in_price_paise)}
                          </p>
                        </div>

                        <div className="flex items-center gap-2">
                          <Button
                            type="button"
                            variant="outline"
                            size="xs"
                            onClick={() => void handleToggleAvailable(item)}
                            className={
                              item.is_available
                                ? "border-[#00A859]/40 bg-[#00A859]/5 font-bold text-[#008F4C]"
                                : "border-[#EAECEF] text-[#686B78]"
                            }
                          >
                            {item.is_available ? "In Stock" : "Out of Stock"}
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            aria-label="Edit item"
                            onClick={() => {
                              setEditingId(item.id);
                              setEditName(item.name);
                              setEditCategory(item.category);
                              setEditPriceRupees(
                                paiseToRupees(item.dine_in_price_paise)
                              );
                              setEditIsVeg(item.is_veg);
                            }}
                          >
                            <Pencil className="size-4 text-[#111827]" />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            aria-label="Delete item"
                            onClick={() => {
                              setConfirmError(null);
                              setConfirmTarget({ kind: "DELETE_ITEM", item });
                            }}
                            className="text-[#D32F2F] hover:bg-red-50 hover:text-[#D32F2F]"
                          >
                            <Trash2 className="size-4" />
                          </Button>
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {confirmTarget && (
        <ConfirmActionModal
          open
          title={
            confirmTarget.kind === "REGENERATE_QR"
              ? "Regenerate Counter QR"
              : "Delete Menu Item"
          }
          description={
            confirmTarget.kind === "REGENERATE_QR"
              ? "Regenerating the Counter QR immediately invalidates any previously printed standee. Drivers must scan the new printed QR for instant payouts."
              : `This permanently removes "${confirmTarget.item.name}" from the restaurant's menu.`
          }
          details={
            confirmTarget.kind === "REGENERATE_QR"
              ? [{ label: "Restaurant", value: restaurant.name }]
              : [
                  { label: "Item", value: confirmTarget.item.name },
                  { label: "Category", value: confirmTarget.item.category },
                  {
                    label: "Price",
                    value: formatINR(confirmTarget.item.dine_in_price_paise),
                  },
                ]
          }
          confirmLabel={
            confirmTarget.kind === "REGENERATE_QR"
              ? "Rotate QR Now"
              : "Delete Item"
          }
          tone="danger"
          submitting={confirmSubmitting}
          error={confirmError}
          onCancel={() => {
            if (!confirmSubmitting) {
              setConfirmTarget(null);
              setConfirmError(null);
            }
          }}
          onConfirm={() => {
            if (confirmTarget.kind === "REGENERATE_QR") {
              return executeRegenerateQr();
            }
            return executeDeleteItem(confirmTarget.item);
          }}
        />
      )}
    </div>
  );
}
