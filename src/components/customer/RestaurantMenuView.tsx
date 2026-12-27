"use client";

import { useEffect, useMemo, useState } from "react";
import {
  ArrowLeft,
  BadgeCheck,
  Loader2,
  Minus,
  Plus,
  Search,
  Star,
  X,
} from "lucide-react";
import { getDishVisualMeta, getRestaurantVisualMeta } from "@/lib/food-catalog";
import { formatINR } from "@/lib/money";
import { FoodImage } from "./FoodImage";
import type { RestaurantCardData } from "./RestaurantCard";
import { VegNonVegIcon } from "./VegNonVegIcon";

export interface MenuDishItem {
  id: string;
  restaurant_id: string;
  name: string;
  category: string;
  is_veg: boolean;
  dine_in_price_paise: number;
  base_price_paise?: number;
  gst_paise?: number;
  display_price_paise?: number;
  is_available: boolean;
  menu_proof_photo_url?: string | null;
}

export interface CartEntry {
  menu_item_id: string;
  name: string;
  dine_in_price_paise: number;
  is_veg: boolean;
  qty: number;
}

interface RestaurantMenuViewProps {
  restaurant: RestaurantCardData;
  menuItems: MenuDishItem[];
  menuLoading: boolean;
  cartItems: CartEntry[];
  initialUnder99?: boolean;
  onBack: () => void;
  onAddItem: (rest: RestaurantCardData, item: MenuDishItem) => void;
  onUpdateQty: (menuItemId: string, delta: number) => void;
}

export function RestaurantMenuView({
  restaurant,
  menuItems,
  menuLoading,
  cartItems,
  initialUnder99 = false,
  onBack,
  onAddItem,
  onUpdateQty,
}: RestaurantMenuViewProps) {
  const [dietFilter, setDietFilter] = useState<"all" | "veg" | "nonveg">("all");
  const [under99Only, setUnder99Only] = useState(Boolean(initialUnder99));
  const [dishSearch, setDishSearch] = useState("");

  useEffect(() => {
    setUnder99Only(Boolean(initialUnder99));
  }, [restaurant.id, initialUnder99]);

  const meta = getRestaurantVisualMeta(restaurant);
  const etaMin = Math.max(10, restaurant.avg_prep_mins);
  const etaMax = etaMin + 5;
  const distKm = (restaurant.distance_meters / 1000).toFixed(1);

  const groupedMenu = useMemo(() => {
    const query = dishSearch.trim().toLowerCase();
    const filtered = menuItems.filter((item) => {
      if (dietFilter === "veg" && !item.is_veg) return false;
      if (dietFilter === "nonveg" && item.is_veg) return false;
      const pricePaise = item.display_price_paise ?? item.dine_in_price_paise;
      if (under99Only && pricePaise > 9900) return false;
      if (
        query &&
        !item.name.toLowerCase().includes(query) &&
        !item.category.toLowerCase().includes(query)
      ) {
        return false;
      }
      return true;
    });

    const map = new Map<string, MenuDishItem[]>();
    for (const item of filtered) {
      const list = map.get(item.category) ?? [];
      list.push(item);
      map.set(item.category, list);
    }
    return [...map.entries()];
  }, [menuItems, dietFilter, under99Only, dishSearch]);

  const hasNonVeg = useMemo(
    () => menuItems.some((item) => !item.is_veg),
    [menuItems]
  );

  return (
    <div className="space-y-4">
      {/* Compact back navigation */}
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 rounded-full bg-[#F4F5F7] px-3 py-1.5 text-[13px] font-bold text-[#111827] hover:bg-[#EAECEF]"
        >
          <ArrowLeft className="size-4" />
          <span>Restaurants</span>
        </button>

        {!restaurant.is_open && (
          <span className="rounded-full bg-[#111827] px-3 py-1 text-[11px] font-bold text-white">
            Currently Closed
          </span>
        )}
      </div>

      {/* Compact Restaurant Info Header Card */}
      <div className="rounded-2xl border border-[#EAECEF] bg-white p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-[20px] leading-tight font-extrabold tracking-tight text-[#111827] sm:text-[22px]">
              {restaurant.name}
            </h1>
            <p className="mt-1 text-[13px] font-medium text-[#686B78]">
              {meta.cuisines}
            </p>
            <p className="mt-0.5 text-[12px] font-medium text-[#686B78] tabular-nums">
              {restaurant.area} • {etaMin}-{etaMax} mins • {distKm} km
            </p>
          </div>

          <div className="shrink-0 overflow-hidden rounded-xl border border-[#EAECEF] text-center">
            <div className="flex items-center justify-center gap-0.5 bg-[#1BA672] px-2.5 py-1 text-[13px] font-extrabold text-white tabular-nums">
              <span>{meta.rating}</span>
              <Star className="size-3 fill-white text-white" />
            </div>
            <div className="bg-white px-2 py-0.5 text-[10px] font-bold text-[#686B78] tabular-nums">
              {meta.ratingCount}
            </div>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[#EAECEF] pt-3">
          <span className="inline-flex items-center gap-1 rounded-md bg-[#00A859]/10 px-2.5 py-1 text-[11px] font-bold text-[#00A859]">
            <BadgeCheck className="size-3.5" />
            Exact Restaurant Menu Prices
          </span>
          <span className="inline-flex items-center rounded-md bg-[#FF2E7E]/10 px-2.5 py-1 text-[11px] font-bold text-[#FF2E7E]">
            ₹0 Platform Fee
          </span>
        </div>
      </div>

      {/* Menu Search & Diet Filters */}
      <div className="space-y-2.5">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-[#686B78]" />
          <input
            type="text"
            value={dishSearch}
            onChange={(e) => setDishSearch(e.target.value)}
            placeholder="Search in menu..."
            className="h-11 w-full rounded-xl bg-[#F4F5F7] pl-10 pr-9 text-[13px] font-medium text-[#111827] placeholder:text-[#686B78] focus:outline-none focus:ring-2 focus:ring-[#00A859]/40"
          />
          {dishSearch && (
            <button
              type="button"
              onClick={() => setDishSearch("")}
              aria-label="Clear menu search"
              className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full p-0.5 text-[#686B78] hover:bg-[#EAECEF]"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>

        <div className="no-scrollbar flex items-center gap-2 overflow-x-auto">
          <button
            type="button"
            onClick={() => setDietFilter((d) => (d === "veg" ? "all" : "veg"))}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-[12px] font-bold transition-colors ${
              dietFilter === "veg"
                ? "border-[#0F8A65] bg-[#0F8A65] text-white"
                : "border-[#EAECEF] bg-white text-[#111827] hover:bg-[#F4F5F7]"
            }`}
          >
            <VegNonVegIcon isVeg={true} size={13} />
            <span>Veg</span>
          </button>

          {hasNonVeg && (
            <button
              type="button"
              onClick={() =>
                setDietFilter((d) => (d === "nonveg" ? "all" : "nonveg"))
              }
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-[12px] font-bold transition-colors ${
                dietFilter === "nonveg"
                  ? "border-[#D32F2F] bg-[#D32F2F] text-white"
                  : "border-[#EAECEF] bg-white text-[#111827] hover:bg-[#F4F5F7]"
              }`}
            >
              <VegNonVegIcon isVeg={false} size={13} />
              <span>Non-Veg</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setUnder99Only((v) => !v)}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-[12px] font-bold transition-colors ${
              under99Only
                ? "border-[#FF2E7E] bg-[#FF2E7E] text-white"
                : "border-[#EAECEF] bg-white text-[#FF2E7E] hover:bg-[#F4F5F7]"
            }`}
          >
            <span className={under99Only ? "text-white" : "text-[#111827]"}>
              Under ₹99
            </span>
          </button>
        </div>
      </div>

      {/* Dish Rows */}
      {menuLoading ? (
        <div className="space-y-4 py-8">
          <div className="flex items-center justify-center gap-2 text-[13px] font-medium text-[#686B78]">
            <Loader2 className="size-4 animate-spin text-[#00A859]" />
            <span>Loading restaurant menu...</span>
          </div>
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="flex items-center justify-between gap-4 border-b border-[#EAECEF] pb-5"
            >
              <div className="flex-1 space-y-2">
                <div className="h-4 w-3/5 animate-pulse rounded bg-[#F4F5F7]" />
                <div className="h-4 w-1/4 animate-pulse rounded bg-[#F4F5F7]" />
                <div className="h-3 w-4/5 animate-pulse rounded bg-[#F4F5F7]" />
              </div>
              <div className="size-[112px] animate-pulse rounded-2xl bg-[#F4F5F7]" />
            </div>
          ))}
        </div>
      ) : groupedMenu.length === 0 ? (
        <div className="rounded-2xl border border-[#EAECEF] bg-[#F4F5F7]/60 px-4 py-10 text-center">
          <p className="text-[14px] font-bold text-[#111827]">
            No matching dishes found
          </p>
          <p className="mt-1 text-[12px] text-[#686B78]">
            Try clearing your search or diet filter.
          </p>
          <button
            type="button"
            onClick={() => {
              setDietFilter("all");
              setUnder99Only(false);
              setDishSearch("");
            }}
            className="mt-3 rounded-lg bg-[#00A859] px-4 py-2 text-xs font-bold text-white hover:bg-[#008F4C]"
          >
            Reset Filters
          </button>
        </div>
      ) : (
        <div className="space-y-6">
          {groupedMenu.map(([category, items]) => (
            <section key={category}>
              <h2 className="border-b border-[#EAECEF] pb-2 text-[16px] font-extrabold tracking-tight text-[#111827]">
                {category}{" "}
                <span className="text-[13px] font-semibold text-[#686B78] tabular-nums">
                  ({items.length})
                </span>
              </h2>

              <div className="divide-y divide-[#EAECEF]">
                {items.map((item) => {
                  const dishMeta = getDishVisualMeta(item);
                  const displayPricePaise =
                    item.display_price_paise ?? item.dine_in_price_paise;
                  const inCart = cartItems.find(
                    (c) => c.menu_item_id === item.id
                  );

                  return (
                    <div
                      key={item.id}
                      className="flex items-start justify-between gap-4 py-5"
                    >
                      {/* Left Column */}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <VegNonVegIcon isVeg={item.is_veg} size={15} />
                          {dishMeta.isBestseller && (
                            <span className="inline-flex items-center gap-0.5 text-[11px] font-bold text-[#D97706]">
                              <Star className="size-3 fill-[#D97706] text-[#D97706]" />
                              Bestseller
                            </span>
                          )}
                        </div>

                        <h3 className="mt-1.5 text-[15px] leading-snug font-bold text-[#111827]">
                          {item.name}
                        </h3>

                        <p className="mt-1 text-[15px] font-extrabold text-[#111827] tabular-nums">
                          {formatINR(displayPricePaise)}
                        </p>

                        <p className="mt-1.5 line-clamp-2 text-[13px] leading-snug text-[#686B78]">
                          {dishMeta.description}
                        </p>
                      </div>

                      {/* Right Column: 112x112 photo + overlapping ADD / stepper (12px overlap) */}
                      <div className="relative w-[112px] shrink-0 pb-3">
                        <div className="relative h-[112px] w-[112px] overflow-hidden rounded-2xl border border-[#EAECEF] bg-[#F4F5F7]">
                          <FoodImage
                            src={dishMeta.image}
                            alt={item.name}
                            sizes="112px"
                            className={`object-cover ${
                              item.is_available ? "" : "opacity-60 grayscale"
                            }`}
                          />
                        </div>

                        <div className="absolute bottom-0 left-1/2 z-10 -translate-x-1/2">
                          {!item.is_available ? (
                            <span className="inline-flex h-[34px] w-[88px] items-center justify-center rounded-lg border border-[#EAECEF] bg-white text-[11px] font-bold text-[#686B78] shadow-[0_2px_8px_rgba(17,24,39,0.06)]">
                              Sold Out
                            </span>
                          ) : inCart ? (
                            <div className="flex h-[34px] w-[92px] items-center justify-between rounded-lg bg-[#00A859] px-1.5 text-white shadow-[0_2px_8px_rgba(0,168,89,0.28)]">
                              <button
                                type="button"
                                onClick={() => onUpdateQty(item.id, -1)}
                                aria-label={`Remove one ${item.name}`}
                                className="flex size-7 items-center justify-center rounded-md hover:bg-[#008F4C]"
                              >
                                <Minus className="size-3.5 stroke-[2.75]" />
                              </button>
                              <span className="text-[13px] font-extrabold tabular-nums">
                                {inCart.qty}
                              </span>
                              <button
                                type="button"
                                disabled={!restaurant.is_open || inCart.qty >= 50}
                                onClick={() => onUpdateQty(item.id, 1)}
                                aria-label={`Add one more ${item.name}`}
                                className="flex size-7 items-center justify-center rounded-md hover:bg-[#008F4C] disabled:cursor-not-allowed disabled:opacity-40"
                              >
                                <Plus className="size-3.5 stroke-[2.75]" />
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={!restaurant.is_open}
                              onClick={() => onAddItem(restaurant, item)}
                              className="inline-flex h-[34px] w-[88px] items-center justify-center rounded-lg border border-[#E5E7EB] bg-white text-[13px] font-extrabold tracking-tight text-[#00A859] uppercase shadow-[0_2px_8px_rgba(17,24,39,0.10)] transition-colors hover:bg-[#F4F5F7] disabled:cursor-not-allowed disabled:text-[#686B78]"
                            >
                              ADD
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
