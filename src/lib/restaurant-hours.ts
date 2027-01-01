import { z } from "zod";

export const IST_DAY_KEYS = [
  "mon",
  "tue",
  "wed",
  "thu",
  "fri",
  "sat",
  "sun",
] as const;

export type IstDayKey = (typeof IST_DAY_KEYS)[number];

export const IST_DAY_LABELS: Record<IstDayKey, string> = {
  mon: "Mon",
  tue: "Tue",
  wed: "Wed",
  thu: "Thu",
  fri: "Fri",
  sat: "Sat",
  sun: "Sun",
};

export interface IstTimeWindow {
  open: string;
  close: string;
}

export type RestaurantOpeningHoursIst = Partial<
  Record<IstDayKey, IstTimeWindow[]>
>;

export const DEFAULT_WEEKLY_OPENING_HOURS_IST: Record<
  IstDayKey,
  IstTimeWindow[]
> = {
  mon: [{ open: "07:00", close: "22:30" }],
  tue: [{ open: "07:00", close: "22:30" }],
  wed: [{ open: "07:00", close: "22:30" }],
  thu: [{ open: "07:00", close: "22:30" }],
  fri: [{ open: "07:00", close: "22:30" }],
  sat: [{ open: "07:00", close: "22:30" }],
  sun: [{ open: "07:00", close: "22:30" }],
};

const HHMM_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;
const IST_OFFSET_MS = 330 * 60_000; // Asia/Kolkata is fixed UTC+05:30 (no DST)
const JS_DAY_TO_IST_KEY: readonly IstDayKey[] = [
  "sun",
  "mon",
  "tue",
  "wed",
  "thu",
  "fri",
  "sat",
];

/**
 * Parses a 24-hour "HH:MM" string into minutes since midnight (0..1439).
 * Returns null if invalid.
 */
export function parseHhmmToMinutes(hhmm: string): number | null {
  const match = HHMM_REGEX.exec(hhmm.trim());
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

export const istTimeWindowSchema = z
  .object({
    open: z.string().regex(HHMM_REGEX, "Open time must be HH:MM (24-hour IST)."),
    close: z
      .string()
      .regex(HHMM_REGEX, "Close time must be HH:MM (24-hour IST)."),
  })
  .refine(
    (w) => {
      const openMins = parseHhmmToMinutes(w.open);
      const closeMins = parseHhmmToMinutes(w.close);
      return openMins !== null && closeMins !== null && openMins < closeMins;
    },
    {
      message: "Close time must be later than open time (same-day IST HH:MM).",
    }
  );

export const openingHoursIstSchema = z
  .object({
    mon: z.array(istTimeWindowSchema).max(6).optional(),
    tue: z.array(istTimeWindowSchema).max(6).optional(),
    wed: z.array(istTimeWindowSchema).max(6).optional(),
    thu: z.array(istTimeWindowSchema).max(6).optional(),
    fri: z.array(istTimeWindowSchema).max(6).optional(),
    sat: z.array(istTimeWindowSchema).max(6).optional(),
    sun: z.array(istTimeWindowSchema).max(6).optional(),
  })
  .strict();

/**
 * Returns the weekday and minute-of-day explicitly in Asia/Kolkata (IST),
 * independent of the host OS timezone.
 */
export function getIstTimeParts(now?: number | Date): {
  jsDay: number;
  dayKey: IstDayKey;
  minutesOfDay: number;
} {
  const nowMs = now instanceof Date ? now.getTime() : (now ?? Date.now());
  const istDate = new Date(nowMs + IST_OFFSET_MS);
  const jsDay = istDate.getUTCDay();
  const dayKey = JS_DAY_TO_IST_KEY[jsDay];
  const minutesOfDay = istDate.getUTCHours() * 60 + istDate.getUTCMinutes();
  return { jsDay, dayKey, minutesOfDay };
}

/**
 * Formats a 24-hour "HH:MM" string as 12-hour clock text (e.g. "4:30 PM").
 */
export function formatHhmm12h(hhmm: string): string {
  const mins = parseHhmmToMinutes(hhmm);
  if (mins === null) return hhmm;
  const h24 = Math.floor(mins / 60);
  const m = mins % 60;
  const suffix = h24 >= 12 ? "PM" : "AM";
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(m).padStart(2, "0")} ${suffix}`;
}

function getValidSortedWindows(
  schedule: RestaurantOpeningHoursIst,
  dayKey: IstDayKey
): Array<{ open: string; close: string; openMins: number; closeMins: number }> {
  const raw = schedule[dayKey];
  if (!Array.isArray(raw)) return [];
  const valid: Array<{
    open: string;
    close: string;
    openMins: number;
    closeMins: number;
  }> = [];
  for (const w of raw) {
    if (!w || typeof w.open !== "string" || typeof w.close !== "string") {
      continue;
    }
    const openMins = parseHhmmToMinutes(w.open);
    const closeMins = parseHhmmToMinutes(w.close);
    if (openMins !== null && closeMins !== null && openMins < closeMins) {
      valid.push({
        open: w.open.trim(),
        close: w.close.trim(),
        openMins,
        closeMins,
      });
    }
  }
  return valid.sort((a, b) => a.openMins - b.openMins);
}

/**
 * Half-open window check [openMins, closeMins) in IST (Asia/Kolkata).
 * Returns true if schedule is null/undefined (unrestricted).
 */
export function isWithinOpeningHoursIst(
  schedule: RestaurantOpeningHoursIst | null | undefined,
  now?: number | Date
): boolean {
  if (schedule == null) return true;
  const { dayKey, minutesOfDay } = getIstTimeParts(now);
  const windows = getValidSortedWindows(schedule, dayKey);
  return windows.some(
    (w) => w.openMins <= minutesOfDay && minutesOfDay < w.closeMins
  );
}

/**
 * Formats today's IST schedule windows for display (e.g. "4:30 PM – 9:00 PM"
 * or "Closed today"). Returns null when no per-restaurant schedule is configured.
 */
export function formatTodayHoursLabelIst(
  schedule: RestaurantOpeningHoursIst | null | undefined,
  now?: number | Date
): string | null {
  if (schedule == null) return null;
  const { dayKey } = getIstTimeParts(now);
  const windows = getValidSortedWindows(schedule, dayKey);
  if (windows.length === 0) return "Closed today";
  return windows
    .map((w) => `${formatHhmm12h(w.open)} – ${formatHhmm12h(w.close)}`)
    .join(", ");
}

/**
 * Computes the next scheduled opening time in IST when currently outside schedule.
 * Returns null when schedule is null/undefined or currently open within schedule.
 */
export function formatNextOpenLabelIst(
  schedule: RestaurantOpeningHoursIst | null | undefined,
  now?: number | Date
): string | null {
  if (schedule == null) return null;
  if (isWithinOpeningHoursIst(schedule, now)) return null;

  const { jsDay, dayKey, minutesOfDay } = getIstTimeParts(now);
  const todayWindows = getValidSortedWindows(schedule, dayKey);
  const upcomingToday = todayWindows.find((w) => w.openMins > minutesOfDay);
  if (upcomingToday) {
    return `Opens today at ${formatHhmm12h(upcomingToday.open)}`;
  }

  for (let offset = 1; offset <= 7; offset += 1) {
    const nextKey = JS_DAY_TO_IST_KEY[(jsDay + offset) % 7];
    const nextWindows = getValidSortedWindows(schedule, nextKey);
    if (nextWindows.length > 0) {
      const first = nextWindows[0];
      if (offset === 1) {
        return `Opens tomorrow at ${formatHhmm12h(first.open)}`;
      }
      return `Opens ${IST_DAY_LABELS[nextKey]} at ${formatHhmm12h(first.open)}`;
    }
  }

  return "Closed this week";
}

export type RestaurantClosedReason =
  | "MANUAL_CLOSED"
  | "GLOBAL_CLOSED"
  | "OUTSIDE_SCHEDULE"
  | null;

export interface RestaurantHoursEvaluation {
  isOpen: boolean;
  globalOpen: boolean;
  manualOpen: boolean;
  withinSchedule: boolean;
  reason: RestaurantClosedReason;
  todayHoursLabel: string | null;
  nextOpenLabel: string | null;
}

export function evaluateRestaurantHoursIst(
  restaurant: {
    is_open: boolean;
    opening_hours_ist?: RestaurantOpeningHoursIst | null;
  },
  platformSettingsOrOpen?: boolean | { ordering_open: boolean } | null,
  now?: number | Date
): RestaurantHoursEvaluation {
  const globalOpen =
    platformSettingsOrOpen == null
      ? true
      : typeof platformSettingsOrOpen === "boolean"
        ? platformSettingsOrOpen
        : Boolean(platformSettingsOrOpen.ordering_open);
  const manualOpen = Boolean(restaurant.is_open);
  const withinSchedule = isWithinOpeningHoursIst(
    restaurant.opening_hours_ist,
    now
  );
  const isOpen = globalOpen && manualOpen && withinSchedule;

  const reason: RestaurantClosedReason = !manualOpen
    ? "MANUAL_CLOSED"
    : !globalOpen
      ? "GLOBAL_CLOSED"
      : !withinSchedule
        ? "OUTSIDE_SCHEDULE"
        : null;

  return {
    isOpen,
    globalOpen,
    manualOpen,
    withinSchedule,
    reason,
    todayHoursLabel: formatTodayHoursLabelIst(
      restaurant.opening_hours_ist,
      now
    ),
    nextOpenLabel: formatNextOpenLabelIst(restaurant.opening_hours_ist, now),
  };
}

export function isRestaurantOpenNowIst(
  restaurant: {
    is_open: boolean;
    opening_hours_ist?: RestaurantOpeningHoursIst | null;
  },
  platformSettingsOrOpen?: boolean | { ordering_open: boolean } | null,
  now?: number | Date
): boolean {
  return evaluateRestaurantHoursIst(restaurant, platformSettingsOrOpen, now)
    .isOpen;
}
