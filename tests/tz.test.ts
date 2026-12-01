import { describe, it, expect } from "vitest";
import { localToUtc, localWeekday, tzOffsetMs } from "@/lib/tz";

describe("timezone helpers", () => {
  it("converts winter local time with the EST offset (UTC-5)", () => {
    const utc = localToUtc("America/New_York", 2026, 12, 8, 9, 0);
    expect(utc.toISOString()).toBe("2026-12-08T14:00:00.000Z");
  });

  it("converts summer local time with the EDT offset (UTC-4)", () => {
    const utc = localToUtc("America/New_York", 2026, 7, 7, 9, 0);
    expect(utc.toISOString()).toBe("2026-07-07T13:00:00.000Z");
  });

  it("handles the spring-forward DST day", () => {
    // 2026-03-08: clocks jump 2:00 -> 3:00 in America/New_York.
    const utc = localToUtc("America/New_York", 2026, 3, 8, 9, 0);
    expect(utc.toISOString()).toBe("2026-03-08T13:00:00.000Z");
  });

  it("reports different offsets in winter and summer", () => {
    const winter = tzOffsetMs("America/New_York", new Date("2026-01-15T12:00:00Z"));
    const summer = tzOffsetMs("America/New_York", new Date("2026-07-15T12:00:00Z"));
    expect(winter).toBe(-5 * 3_600_000);
    expect(summer).toBe(-4 * 3_600_000);
  });

  it("computes weekdays for local dates", () => {
    expect(localWeekday(2026, 12, 8)).toBe(2); // Tuesday
    expect(localWeekday(2026, 12, 6)).toBe(0); // Sunday
  });
});
