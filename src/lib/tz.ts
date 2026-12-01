/**
 * Minimal IANA timezone helpers built on Intl (no external dependency).
 *
 * A booking business thinks in local wall-clock time ("Tuesdays 9:00-17:00 in
 * America/New_York"); the database stores UTC instants. These helpers convert
 * between the two, correctly across DST transitions.
 */

const dtfCache = new Map<string, Intl.DateTimeFormat>();

function dtf(timeZone: string): Intl.DateTimeFormat {
  let f = dtfCache.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });
    dtfCache.set(timeZone, f);
  }
  return f;
}

/** Offset of `timeZone` from UTC, in milliseconds, at the given UTC instant. */
export function tzOffsetMs(timeZone: string, utcInstant: Date): number {
  const parts = dtf(timeZone).formatToParts(utcInstant);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const asUtc = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour") % 24,
    get("minute"),
    get("second"),
  );
  return asUtc - Math.floor(utcInstant.getTime() / 1000) * 1000;
}

/**
 * Convert a local wall-clock time in `timeZone` to the corresponding UTC Date.
 * Two-pass: the offset depends on the instant, which depends on the offset.
 */
export function localToUtc(
  timeZone: string,
  year: number,
  month: number, // 1-12
  day: number,
  hour: number,
  minute: number,
): Date {
  const guessUtc = Date.UTC(year, month - 1, day, hour, minute, 0);
  const off1 = tzOffsetMs(timeZone, new Date(guessUtc));
  let utc = guessUtc - off1;
  const off2 = tzOffsetMs(timeZone, new Date(utc));
  if (off2 !== off1) {
    utc = guessUtc - off2;
  }
  return new Date(utc);
}

/** Weekday (0 = Sunday) of a local date, independent of the host timezone. */
export function localWeekday(year: number, month: number, day: number): number {
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}
