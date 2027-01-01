"use client";

import { BadgeCheck, Clock, Star } from "lucide-react";
import { getRestaurantVisualMeta } from "@/lib/food-catalog";
import { formatINR } from "@/lib/money";
import { computeEtaRange } from "@/lib/restaurant-discovery";
import type { RestaurantOpeningHoursIst } from "@/lib/restaurant-hours";
import { FoodImage } from "./FoodImage";
import { VegNonVegIcon } from "./VegNonVegIcon";

export interface RestaurantCardData {
  id: string;
  name: string;
  area: string;
  address: string;
  lat: number;
  lng: number;
  is_open: boolean;
  opening_hours_ist?: RestaurantOpeningHoursIst | null;
  today_hours_label?: string | null;
  next_open_label?: string | null;
  avg_prep_mins: number;
  distance_meters: number;
  verified_dine_in: boolean;
  menu_item_count: number;
  min_price_paise?: number | null;
  is_pure_veg?: boolean;
  avg_rating?: number | null;
  rating_count?: number | null;
  categories?: string[];
  dish_names?: string[];
}

interface RestaurantCardProps {
  restaurant: RestaurantCardData;
  onSelect: (restaurant: RestaurantCardData) => void;
  priority?: boolean;
}

export function RestaurantCard({
  restaurant,
  onSelect,
  priority = false,
}: RestaurantCardProps) {
  const meta = getRestaurantVisualMeta(restaurant);
  const { min: etaMin, max: etaMax } = computeEtaRange(
    restaurant.avg_prep_mins,
    restaurant.distance_meters
  );
  const distKm = (restaurant.distance_meters / 1000).toFixed(1);
  const hasUnder99 =
    restaurant.min_price_paise !== null &&
    restaurant.min_price_paise !== undefined &&
    restaurant.min_price_paise <= 9900;

  return (
    <button
      type="button"
      onClick={() => onSelect(restaurant)}
      className="group block w-full bg-white text-left focus:outline-none"
    >
      <div className="relative aspect-[16/10] w-full overflow-hidden rounded-2xl bg-[#F4F5F7]">
        <FoodImage
          src={meta.coverImage}
          alt={restaurant.name}
          sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 33vw"
          priority={priority}
          className={`object-cover transition-transform duration-300 group-hover:scale-[1.03] ${
            restaurant.is_open ? "" : "grayscale"
          }`}
        />

        {/* Bottom dark gradient overlay for crisp text legibility */}
        <div
          className="pointer-events-none absolute inset-0"
          style={{
            background:
              "linear-gradient(to top, rgba(0,0,0,0.78) 0%, rgba(0,0,0,0.22) 48%, transparent 100%)",
          }}
        />

        {/* Top-left sparing badge */}
        <div className="absolute left-3 top-3 flex flex-wrap items-center gap-1.5">
          {!restaurant.is_open ? (
            <span className="rounded-md bg-[#111827]/90 px-2 py-0.5 text-[11px] font-bold text-white">
              Currently Closed
            </span>
          ) : hasUnder99 ? (
            <span className="rounded-md bg-[#FF2E7E] px-2 py-0.5 text-[11px] font-extrabold tracking-tight text-white">
              Under ₹99
            </span>
          ) : null}
          {restaurant.is_pure_veg && (
            <span className="inline-flex items-center gap-1 rounded-md bg-white/95 px-2 py-0.5 text-[11px] font-bold text-[#0F8A65] shadow-sm">
              <VegNonVegIcon isVeg={true} size={11} />
              <span>Pure Veg</span>
            </span>
          )}
        </div>

        {/* Bottom-left bold white overlay text */}
        <div className="absolute bottom-3 left-3 right-3">
          <p className="text-[13px] font-extrabold tracking-tight text-white uppercase sm:text-[14px]">
            {meta.overlayHeadline}
          </p>
          {restaurant.min_price_paise !== null &&
            restaurant.min_price_paise !== undefined && (
              <p className="text-[11px] font-semibold text-white/90 tabular-nums">
                Items from {formatINR(restaurant.min_price_paise)}
              </p>
            )}
        </div>
      </div>

      {/* White content area below photo */}
      <div className="pt-2.5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="truncate text-[16px] font-extrabold tracking-tight text-[#111827] group-hover:text-[#00A859]">
            {restaurant.name}
          </h3>
          {meta.rating ? (
            <span className="inline-flex shrink-0 items-center gap-0.5 rounded-md bg-[#1BA672] px-1.5 py-0.5 text-[12px] font-bold text-white tabular-nums">
              <span>{meta.rating}</span>
              <Star className="size-3 fill-white text-white" />
            </span>
          ) : (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[#00A859]/25 bg-[#00A859]/8 px-1.5 py-0.5 text-[10px] font-bold text-[#008F4C]">
              <BadgeCheck className="size-3" />
              <span>Verified Menu</span>
            </span>
          )}
        </div>

        <p className="mt-0.5 truncate text-[13px] font-medium text-[#686B78]">
          {etaMin}-{etaMax} mins • {distKm} km • {meta.cuisines}
        </p>

        {(!restaurant.is_open && restaurant.next_open_label) ||
        restaurant.today_hours_label ? (
          <p
            className={`mt-1 flex items-center gap-1 truncate text-[11px] font-semibold tabular-nums ${
              !restaurant.is_open && restaurant.next_open_label
                ? "text-amber-700"
                : "text-[#686B78]"
            }`}
          >
            <Clock className="size-3 shrink-0" />
            <span className="truncate">
              {!restaurant.is_open && restaurant.next_open_label
                ? `${restaurant.next_open_label} IST`
                : `${restaurant.today_hours_label} IST`}
            </span>
          </p>
        ) : null}
      </div>
    </button>
  );
}
