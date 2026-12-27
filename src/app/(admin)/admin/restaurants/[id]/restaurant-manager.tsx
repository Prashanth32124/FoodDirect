"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  Check,
  Loader2,
  Pencil,
  Plus,
  QrCode,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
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

interface RestaurantDetail {
  id: string;
  name: string;
  area: string;
  address: string;
  lat: number;
  lng: number;
  pg_beneficiary_id: string | null;
  is_open: boolean;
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

export function RestaurantManager({ restaurantId }: { restaurantId: string }) {
  const [restaurant, setRestaurant] = useState<RestaurantDetail | null>(null);
  const [items, setItems] = useState<MenuItem[]>([]);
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
        error?: string;
      };
      if (!restRes.ok || !restData.restaurant) {
        setError(restData.error ?? "Restaurant not found.");
        return;
      }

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
      setNotice("Restaurant details saved.");
    } catch {
      setError("Network error saving restaurant.");
    } finally {
      setSavingRest(false);
    }
  }

  async function handleRegenerateQr() {
    const confirmed = window.confirm(
      "Regenerating the Counter QR immediately invalidates any previously printed standee. Continue?"
    );
    if (!confirmed) return;

    setError(null);
    setNotice(null);
    setRegeneratingQr(true);
    try {
      const res = await fetch(`/api/admin/restaurants/${restaurantId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ regenerate_qr: true }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Failed to regenerate Counter QR.");
        return;
      }
      setNotice("Counter QR rotated. Previous standee QR is now revoked.");
    } catch {
      setError("Network error regenerating QR.");
    } finally {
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
      setNotice(`Added "${data.item.name}" at ${formatINR(data.item.dine_in_price_paise)}.`);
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

  async function handleDeleteItem(item: MenuItem) {
    const confirmed = window.confirm(`Delete "${item.name}" from menu?`);
    if (!confirmed) return;

    setError(null);
    try {
      const res = await fetch(`/api/admin/menu/${item.id}`, {
        method: "DELETE",
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(data.error ?? "Failed to delete item.");
        return;
      }
      setItems((prev) => prev.filter((row) => row.id !== item.id));
    } catch {
      setError("Network error deleting item.");
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center gap-2 rounded-xl border border-border bg-card py-16 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        <span>Loading restaurant &amp; dine-in menu...</span>
      </div>
    );
  }

  if (!restaurant) {
    return (
      <Card className="border-destructive/30 bg-card">
        <CardContent className="py-10 text-center text-sm text-destructive">
          {error ?? "Restaurant not found."}
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      {error && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm font-medium text-destructive">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-lg border border-accent/30 bg-accent/10 p-3 text-sm font-medium text-primary">
          {notice}
        </div>
      )}

      {/* Restaurant Settings Card */}
      <Card className="border-border bg-card">
        <CardHeader className="flex flex-wrap items-start justify-between gap-3 sm:flex-row">
          <div>
            <CardTitle className="text-xl font-bold text-primary">
              {restaurant.name}
            </CardTitle>
            <CardDescription className="text-xs">
              Beneficiary: {restaurant.pg_beneficiary_id ?? "Pending"}
            </CardDescription>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link
              href={`/admin/restaurants/${restaurant.id}/qr`}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-accent px-3 text-xs font-semibold text-accent-foreground hover:bg-accent/90"
            >
              <QrCode className="size-4" />
              <span>Counter QR Standee</span>
            </Link>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={regeneratingQr}
              onClick={handleRegenerateQr}
              className="h-9 gap-1.5 text-xs"
            >
              <RefreshCw
                className={`size-3.5 ${regeneratingQr ? "animate-spin" : ""}`}
              />
              <span>Regenerate QR</span>
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          <form className="grid grid-cols-1 gap-3 sm:grid-cols-3" onSubmit={handleSaveRestaurant}>
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="edit-rest-name">Restaurant Name</Label>
              <Input
                id="edit-rest-name"
                value={rName}
                onChange={(e) => setRName(e.target.value)}
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="edit-rest-area">Area</Label>
              <Input
                id="edit-rest-area"
                value={rArea}
                onChange={(e) => setRArea(e.target.value)}
                required
              />
            </div>
            <div className="space-y-1.5 sm:col-span-3">
              <Label htmlFor="edit-rest-address">Address</Label>
              <Input
                id="edit-rest-address"
                value={rAddress}
                onChange={(e) => setRAddress(e.target.value)}
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="edit-rest-lat">Latitude</Label>
              <Input
                id="edit-rest-lat"
                value={rLat}
                onChange={(e) => setRLat(e.target.value)}
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="edit-rest-lng">Longitude</Label>
              <Input
                id="edit-rest-lng"
                value={rLng}
                onChange={(e) => setRLng(e.target.value)}
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="edit-rest-prep">Avg Prep (mins)</Label>
              <Input
                id="edit-rest-prep"
                type="number"
                min={5}
                max={120}
                value={rPrep}
                onChange={(e) => setRPrep(e.target.value)}
                required
              />
            </div>
            <div className="flex items-center justify-between gap-3 sm:col-span-3 pt-1">
              <label className="inline-flex cursor-pointer items-center gap-2 text-sm font-medium text-primary">
                <input
                  type="checkbox"
                  checked={rOpen}
                  onChange={(e) => setROpen(e.target.checked)}
                  className="size-4 accent-[#0D9488]"
                />
                <span>Restaurant is currently Open</span>
              </label>
              <Button
                type="submit"
                disabled={savingRest}
                className="bg-primary text-primary-foreground hover:bg-primary/90"
              >
                {savingRest ? "Saving..." : "Save Restaurant"}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {/* Verified Dine-In Menu Manager */}
      <Card className="border-border bg-card">
        <CardHeader>
          <CardTitle className="text-lg font-bold text-primary">
            Verified Dine-In Menu ({items.length})
          </CardTitle>
          <CardDescription className="text-xs">
            Enter Rupee amounts (e.g. 180.50); converted strictly via{" "}
            <code className="rounded bg-muted px-1 font-mono">rupeesToPaise</code>{" "}
            and stored as integer paise.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          {/* Add Item Form */}
          <form
            className="grid grid-cols-1 gap-3 rounded-xl border border-border bg-muted p-4 sm:grid-cols-6"
            onSubmit={handleAddMenuItem}
          >
            <div className="space-y-1 sm:col-span-2">
              <Label htmlFor="new-item-name">Item Name</Label>
              <Input
                id="new-item-name"
                required
                value={itemName}
                onChange={(e) => setItemName(e.target.value)}
                placeholder="Masala Dosa"
              />
            </div>
            <div className="space-y-1 sm:col-span-1">
              <Label htmlFor="new-item-cat">Category</Label>
              <Input
                id="new-item-cat"
                required
                value={itemCategory}
                onChange={(e) => setItemCategory(e.target.value)}
                placeholder="Tiffins"
              />
            </div>
            <div className="space-y-1 sm:col-span-1">
              <Label htmlFor="new-item-price">Price (₹)</Label>
              <Input
                id="new-item-price"
                required
                inputMode="decimal"
                value={itemPriceRupees}
                onChange={(e) => setItemPriceRupees(e.target.value)}
                placeholder="75.00"
              />
            </div>
            <div className="space-y-1 sm:col-span-1">
              <Label>Type</Label>
              <Button
                type="button"
                variant="outline"
                onClick={() => setItemIsVeg((v) => !v)}
                className={`h-9 w-full text-xs font-semibold ${
                  itemIsVeg
                    ? "border-emerald-600/40 text-emerald-700"
                    : "border-red-600/40 text-red-700"
                }`}
              >
                {itemIsVeg ? "● Veg" : "● Non-Veg"}
              </Button>
            </div>
            <div className="flex items-end sm:col-span-1">
              <Button
                type="submit"
                disabled={addingItem}
                className="h-9 w-full gap-1 bg-accent text-accent-foreground hover:bg-accent/90"
              >
                <Plus className="size-4" />
                <span>Add</span>
              </Button>
            </div>
            <div className="space-y-1 sm:col-span-6">
              <Label htmlFor="new-item-photo">
                Menu Proof Photo URL (optional)
              </Label>
              <Input
                id="new-item-photo"
                type="url"
                value={itemPhotoUrl}
                onChange={(e) => setItemPhotoUrl(e.target.value)}
                placeholder="https://..."
              />
            </div>
          </form>

          <Separator />

          {/* Menu Items List */}
          {items.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">
              No menu items yet. Add the first dine-in dish above.
            </p>
          ) : (
            <div className="space-y-2">
              {items.map((item) => {
                const isEditing = editingId === item.id;
                return (
                  <div
                    key={item.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-background p-3"
                  >
                    {isEditing ? (
                      <div className="flex flex-1 flex-wrap items-center gap-2">
                        <Input
                          value={editName}
                          onChange={(e) => setEditName(e.target.value)}
                          className="h-8 min-w-36 flex-1"
                        />
                        <Input
                          value={editCategory}
                          onChange={(e) => setEditCategory(e.target.value)}
                          className="h-8 w-28"
                        />
                        <Input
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
                          className="bg-accent text-accent-foreground hover:bg-accent/90"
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
                          <div className="flex items-center gap-2">
                            <span
                              className={`inline-block size-2.5 shrink-0 rounded-full ${
                                item.is_veg ? "bg-emerald-600" : "bg-red-600"
                              }`}
                              title={item.is_veg ? "Vegetarian" : "Non-Vegetarian"}
                            />
                            <span className="text-sm font-semibold text-primary">
                              {item.name}
                            </span>
                            <Badge variant="outline" className="text-[10px]">
                              {item.category}
                            </Badge>
                          </div>
                          <p className="mt-0.5 text-xs font-bold text-foreground">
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
                                ? "border-accent/40 text-accent"
                                : "text-muted-foreground"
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
                            <Pencil className="size-4" />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            aria-label="Delete item"
                            onClick={() => void handleDeleteItem(item)}
                            className="text-destructive hover:text-destructive"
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
    </div>
  );
}
