import { describe, expect, it } from "vitest";
import {
  evaluateRestaurantHoursIst,
  formatHhmm12h,
  formatNextOpenLabelIst,
  formatTodayHoursLabelIst,
  getIstTimeParts,
  isRestaurantOpenNowIst,
  isWithinOpeningHoursIst,
  openingHoursIstSchema,
  type RestaurantOpeningHoursIst,
} from "@/lib/restaurant-hours";

// Mon–Sun schedule matching Naresh Pani Puri example:
// Mon & Sun: 16:30–21:00 IST; Tue–Sat: 16:00–21:00 IST
const NARESH_SCHEDULE: RestaurantOpeningHoursIst = {
  mon: [{ open: "16:30", close: "21:00" }],
  tue: [{ open: "16:00", close: "21:00" }],
  wed: [{ open: "16:00", close: "21:00" }],
  thu: [{ open: "16:00", close: "21:00" }],
  fri: [{ open: "16:00", close: "21:00" }],
  sat: [{ open: "16:00", close: "21:00" }],
  sun: [{ open: "16:30", close: "21:00" }],
};

describe("restaurant-hours (IST / Asia/Kolkata)", () => {
  it("converts UTC timestamps explicitly to Asia/Kolkata including midnight rollover", () => {
    // 2026-01-05 is Monday
    expect(getIstTimeParts(Date.parse("2026-01-05T10:29:00Z"))).toMatchObject({
      dayKey: "mon",
      minutesOfDay: 15 * 60 + 59,
    });
    expect(getIstTimeParts(Date.parse("2026-01-05T11:00:00Z"))).toMatchObject({
      dayKey: "mon",
      minutesOfDay: 16 * 60 + 30,
    });
    // 19:00 UTC Monday === 00:30 IST Tuesday
    expect(getIstTimeParts(Date.parse("2026-01-05T19:00:00Z"))).toMatchObject({
      dayKey: "tue",
      minutesOfDay: 30,
    });
  });

  it("formats 24-hour times to 12-hour labels cleanly", () => {
    expect(formatHhmm12h("00:00")).toBe("12:00 AM");
    expect(formatHhmm12h("07:00")).toBe("7:00 AM");
    expect(formatHhmm12h("12:00")).toBe("12:00 PM");
    expect(formatHhmm12h("16:00")).toBe("4:00 PM");
    expect(formatHhmm12h("16:30")).toBe("4:30 PM");
    expect(formatHhmm12h("21:00")).toBe("9:00 PM");
  });

  it("treats null/undefined schedules as unrestricted (governed by is_open + global)", () => {
    const monMorning = Date.parse("2026-01-05T03:00:00Z"); // Mon 08:30 IST
    const openEval = evaluateRestaurantHoursIst(
      { is_open: true, opening_hours_ist: null },
      { ordering_open: true },
      monMorning
    );
    expect(openEval).toEqual({
      isOpen: true,
      globalOpen: true,
      manualOpen: true,
      withinSchedule: true,
      reason: null,
      todayHoursLabel: null,
      nextOpenLabel: null,
    });

    const manualClosedEval = evaluateRestaurantHoursIst(
      { is_open: false, opening_hours_ist: null },
      true,
      monMorning
    );
    expect(manualClosedEval.isOpen).toBe(false);
    expect(manualClosedEval.reason).toBe("MANUAL_CLOSED");
    expect(
      isRestaurantOpenNowIst({ is_open: true }, true, monMorning)
    ).toBe(true);
  });

  it("enforces exact half-open [open, close) IST boundaries on Mon/Sun vs Tue–Sat", () => {
    // Monday 2026-01-05: 16:30–21:00 IST
    expect(
      isWithinOpeningHoursIst(
        NARESH_SCHEDULE,
        Date.parse("2026-01-05T10:59:00Z") // Mon 16:29 IST
      )
    ).toBe(false);
    expect(
      formatNextOpenLabelIst(
        NARESH_SCHEDULE,
        Date.parse("2026-01-05T10:59:00Z") // Mon 16:29 IST
      )
    ).toBe("Opens today at 4:30 PM");
    expect(
      isWithinOpeningHoursIst(
        NARESH_SCHEDULE,
        Date.parse("2026-01-05T11:00:00Z") // Mon 16:30 IST
      )
    ).toBe(true);
    expect(
      isWithinOpeningHoursIst(
        NARESH_SCHEDULE,
        Date.parse("2026-01-05T15:29:00Z") // Mon 20:59 IST
      )
    ).toBe(true);
    expect(
      isWithinOpeningHoursIst(
        NARESH_SCHEDULE,
        Date.parse("2026-01-05T15:30:00Z") // Mon 21:00 IST
      )
    ).toBe(false);
    expect(
      formatNextOpenLabelIst(
        NARESH_SCHEDULE,
        Date.parse("2026-01-05T15:30:00Z") // Mon 21:00 IST
      )
    ).toBe("Opens tomorrow at 4:00 PM");

    // Tuesday 2026-01-06: 16:00–21:00 IST
    expect(
      isWithinOpeningHoursIst(
        NARESH_SCHEDULE,
        Date.parse("2026-01-06T10:29:00Z") // Tue 15:59 IST
      )
    ).toBe(false);
    expect(
      formatNextOpenLabelIst(
        NARESH_SCHEDULE,
        Date.parse("2026-01-06T10:29:00Z") // Tue 15:59 IST
      )
    ).toBe("Opens today at 4:00 PM");
    expect(
      isWithinOpeningHoursIst(
        NARESH_SCHEDULE,
        Date.parse("2026-01-06T10:30:00Z") // Tue 16:00 IST
      )
    ).toBe(true);
    expect(
      isWithinOpeningHoursIst(
        NARESH_SCHEDULE,
        Date.parse("2026-01-06T15:29:00Z") // Tue 20:59 IST
      )
    ).toBe(true);
    expect(
      isWithinOpeningHoursIst(
        NARESH_SCHEDULE,
        Date.parse("2026-01-06T15:30:00Z") // Tue 21:00 IST
      )
    ).toBe(false);

    // Sunday 2026-01-04: 16:30–21:00 IST
    expect(
      isWithinOpeningHoursIst(
        NARESH_SCHEDULE,
        Date.parse("2026-01-04T10:59:00Z") // Sun 16:29 IST
      )
    ).toBe(false);
    expect(
      formatNextOpenLabelIst(
        NARESH_SCHEDULE,
        Date.parse("2026-01-04T10:59:00Z") // Sun 16:29 IST
      )
    ).toBe("Opens today at 4:30 PM");
    expect(
      isWithinOpeningHoursIst(
        NARESH_SCHEDULE,
        Date.parse("2026-01-04T11:00:00Z") // Sun 16:30 IST
      )
    ).toBe(true);
  });

  it("lets manual is_open=false override scheduled open hours", () => {
    const tueEvening = Date.parse("2026-01-06T11:30:00Z"); // Tue 17:00 IST
    const res = evaluateRestaurantHoursIst(
      { is_open: false, opening_hours_ist: NARESH_SCHEDULE },
      { ordering_open: true },
      tueEvening
    );
    expect(res.isOpen).toBe(false);
    expect(res.withinSchedule).toBe(true);
    expect(res.reason).toBe("MANUAL_CLOSED");
  });

  it("lets global platform_settings closed override scheduled open hours", () => {
    const tueEvening = Date.parse("2026-01-06T11:30:00Z"); // Tue 17:00 IST
    const res = evaluateRestaurantHoursIst(
      { is_open: true, opening_hours_ist: NARESH_SCHEDULE },
      { ordering_open: false },
      tueEvening
    );
    expect(res.isOpen).toBe(false);
    expect(res.withinSchedule).toBe(true);
    expect(res.manualOpen).toBe(true);
    expect(res.globalOpen).toBe(false);
    expect(res.reason).toBe("GLOBAL_CLOSED");
  });

  it("handles closed weekdays ([]) and computes next open day label", () => {
    const scheduleWithWedClosed: RestaurantOpeningHoursIst = {
      ...NARESH_SCHEDULE,
      wed: [],
    };
    const wedAfternoon = Date.parse("2026-01-07T11:30:00Z"); // Wed 17:00 IST
    expect(isWithinOpeningHoursIst(scheduleWithWedClosed, wedAfternoon)).toBe(
      false
    );
    expect(formatTodayHoursLabelIst(scheduleWithWedClosed, wedAfternoon)).toBe(
      "Closed today"
    );
    expect(formatNextOpenLabelIst(scheduleWithWedClosed, wedAfternoon)).toBe(
      "Opens tomorrow at 4:00 PM"
    );
  });

  it("formats weekday labels and returns null nextOpenLabel when open", () => {
    const monOpen = Date.parse("2026-01-05T11:30:00Z"); // Mon 17:00 IST
    expect(formatTodayHoursLabelIst(NARESH_SCHEDULE, monOpen)).toBe(
      "4:30 PM – 9:00 PM"
    );
    expect(formatNextOpenLabelIst(NARESH_SCHEDULE, monOpen)).toBeNull();
  });

  it("validates openingHoursIstSchema strictly", () => {
    expect(openingHoursIstSchema.safeParse(NARESH_SCHEDULE).success).toBe(true);
    expect(
      openingHoursIstSchema.safeParse({
        mon: [{ open: "21:00", close: "16:00" }],
      }).success
    ).toBe(false);
    expect(
      openingHoursIstSchema.safeParse({
        mon: [{ open: "16:00", close: "16:00" }],
      }).success
    ).toBe(false);
    expect(
      openingHoursIstSchema.safeParse({
        mon: [{ open: "25:00", close: "26:00" }],
      }).success
    ).toBe(false);
    expect(
      openingHoursIstSchema.safeParse({
        monday: [{ open: "09:00", close: "17:00" }],
      }).success
    ).toBe(false);
  });
});
