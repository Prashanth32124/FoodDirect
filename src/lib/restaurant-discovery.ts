export type FilterKey = "under99" | "openNow" | "under25Mins" | "pureVeg";
export type SortMode = "nearest" | "priceLowToHigh";

export interface DiscoverableRestaurant {
  id: string;
  name: string;
  area: string;
  address: string;
  is_open: boolean;
  avg_prep_mins: number;
  distance_meters: number;
  min_price_paise?: number | null;
  is_pure_veg?: boolean;
  categories?: string[];
  dish_names?: string[];
}

/**
 * Matches the checkout ETA formula in `src/lib/pricing.ts`:
 * prep time + travel time (`ceil(distance_m / 350)`, minimum 5 mins), floored at 10 mins.
 */
export function computeEstimatedDeliveryMins(
  avgPrepMins: number,
  distanceMeters: number
): number {
  const safePrep = Number.isFinite(avgPrepMins) ? Math.round(avgPrepMins) : 15;
  const safeDist = Number.isFinite(distanceMeters) ? Math.max(0, distanceMeters) : 0;
  return Math.max(10, safePrep + Math.max(5, Math.ceil(safeDist / 350)));
}

export function computeEtaRange(
  avgPrepMins: number,
  distanceMeters: number
): { min: number; max: number } {
  const min = computeEstimatedDeliveryMins(avgPrepMins, distanceMeters);
  return { min, max: min + 5 };
}

/**
 * Always places open kitchens above closed ones while preserving secondary
 * ordering (nearest distance or lowest price) within each group.
 */
export function sortRestaurantsOpenFirst<
  T extends {
    is_open: boolean;
    distance_meters: number;
    min_price_paise?: number | null;
  },
>(restaurants: readonly T[], sortMode: SortMode = "nearest"): T[] {
  return [...restaurants].sort((a, b) => {
    if (a.is_open !== b.is_open) {
      return a.is_open ? -1 : 1;
    }

    if (sortMode === "priceLowToHigh") {
      const aPrice =
        typeof a.min_price_paise === "number" && Number.isFinite(a.min_price_paise)
          ? a.min_price_paise
          : Number.MAX_SAFE_INTEGER;
      const bPrice =
        typeof b.min_price_paise === "number" && Number.isFinite(b.min_price_paise)
          ? b.min_price_paise
          : Number.MAX_SAFE_INTEGER;
      if (aPrice !== bPrice) {
        return aPrice - bPrice;
      }
    }

    return a.distance_meters - b.distance_meters;
  });
}

const UNDER_99_REGEX =
  /^(?:(?:under|below|upto|up\s+to|<=|<)\s*(?:₹|rs\.?|inr)?\s*99|(?:₹|rs\.?|inr)\s*99|99)$/i;

/**
 * Matches flexible "under 99" queries such as "under 99", "under99",
 * "under ₹99", "below 99", "<99", "<= 99", "rs 99", or "99".
 */
export function isUnder99SearchQuery(rawQuery: string): boolean {
  const cleaned = rawQuery.trim().replace(/\s+/g, " ");
  if (!cleaned) return false;
  return UNDER_99_REGEX.test(cleaned);
}

export function filterAndSortRestaurants<T extends DiscoverableRestaurant>(
  restaurants: readonly T[],
  options: {
    query: string;
    cravingKeywords?: readonly string[] | null;
    activeFilters: ReadonlySet<FilterKey>;
    sortMode: SortMode;
  }
): T[] {
  const trimmedQuery = options.query.trim().toLowerCase();
  const isUnder99Query = isUnder99SearchQuery(trimmedQuery);

  const filtered = restaurants.filter((rest) => {
    const searchable = [
      rest.name,
      rest.area,
      rest.address,
      ...(rest.categories ?? []),
      ...(rest.dish_names ?? []),
    ]
      .join(" ")
      .toLowerCase();

    if (trimmedQuery) {
      if (isUnder99Query) {
        if (
          rest.min_price_paise === null ||
          rest.min_price_paise === undefined ||
          rest.min_price_paise > 9900
        ) {
          return false;
        }
      } else if (!searchable.includes(trimmedQuery)) {
        return false;
      }
    }

    if (options.cravingKeywords && options.cravingKeywords.length > 0) {
      const matchesCraving = options.cravingKeywords.some((kw) =>
        searchable.includes(kw.toLowerCase())
      );
      if (!matchesCraving) return false;
    }

    if (options.activeFilters.has("under99")) {
      if (
        rest.min_price_paise === null ||
        rest.min_price_paise === undefined ||
        rest.min_price_paise > 9900
      ) {
        return false;
      }
    }

    if (options.activeFilters.has("openNow") && !rest.is_open) {
      return false;
    }

    if (options.activeFilters.has("pureVeg") && !rest.is_pure_veg) {
      return false;
    }

    if (options.activeFilters.has("under25Mins")) {
      if (
        computeEstimatedDeliveryMins(rest.avg_prep_mins, rest.distance_meters) > 25
      ) {
        return false;
      }
    }

    return true;
  });

  return sortRestaurantsOpenFirst(filtered, options.sortMode);
}

export function hasActiveDiscoveryControls(options: {
  query: string;
  selectedCraving: string | null;
  activeFilters: ReadonlySet<FilterKey>;
  sortMode: SortMode;
}): boolean {
  return (
    options.query.trim().length > 0 ||
    options.selectedCraving !== null ||
    options.activeFilters.size > 0 ||
    options.sortMode !== "nearest"
  );
}
