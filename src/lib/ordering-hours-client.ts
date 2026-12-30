export interface OrderingHoursResponse {
  ordering_open: boolean;
  reason: string | null;
  support_open_time?: string;
  last_checkout_time?: string;
  support_close_time?: string;
}

const CACHE_TTL_MS = 60_000;

let cachedData: OrderingHoursResponse | null = null;
let cacheExpiresAt = 0;
let inFlightPromise: Promise<OrderingHoursResponse | null> | null = null;

/**
 * Deduplicates concurrent `GET /api/settings/ordering-hours` calls across
 * `CustomerWebApp` and `CustomerFooter` on initial page mount and caches briefly.
 */
export async function fetchOrderingHoursClient(): Promise<OrderingHoursResponse | null> {
  if (typeof window === "undefined") return null;

  const now = Date.now();
  if (cachedData && cacheExpiresAt > now) {
    return cachedData;
  }
  if (inFlightPromise) {
    return inFlightPromise;
  }

  inFlightPromise = fetch("/api/settings/ordering-hours", { cache: "no-store" })
    .then(async (res) => {
      if (!res.ok) return null;
      const json = (await res.json()) as Partial<OrderingHoursResponse>;
      if (typeof json?.ordering_open !== "boolean") return null;
      const normalized: OrderingHoursResponse = {
        ordering_open: json.ordering_open,
        reason: typeof json.reason === "string" ? json.reason : null,
        support_open_time:
          typeof json.support_open_time === "string"
            ? json.support_open_time
            : undefined,
        last_checkout_time:
          typeof json.last_checkout_time === "string"
            ? json.last_checkout_time
            : undefined,
        support_close_time:
          typeof json.support_close_time === "string"
            ? json.support_close_time
            : undefined,
      };
      cachedData = normalized;
      cacheExpiresAt = Date.now() + CACHE_TTL_MS;
      return normalized;
    })
    .catch(() => null)
    .finally(() => {
      inFlightPromise = null;
    });

  return inFlightPromise;
}

export function resetOrderingHoursClientCache(): void {
  cachedData = null;
  cacheExpiresAt = 0;
  inFlightPromise = null;
}
