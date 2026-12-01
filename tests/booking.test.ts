import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { pool } from "@/lib/db";
import { SCHEMA_SQL } from "@/lib/schema";
import {
  cancelAppointment,
  confirmAppointment,
  createHold,
  getAvailability,
  HoldExpiredError,
  NotFoundError,
  rescheduleAppointment,
  SlotUnavailableError,
} from "@/lib/booking";

// Tuesday 2026-12-08, America/New_York (EST, UTC-5): 09:00 local = 14:00 UTC.
const DATE = "2026-12-08";
const at = (hourUtc: number, minute = 0) =>
  new Date(Date.UTC(2026, 11, 8, hourUtc, minute));

let businessId: number;
let serviceId: number;
let resourceId: number;
let otherBusinessId: number;

beforeAll(async () => {
  await pool.query(SCHEMA_SQL);
});

beforeEach(async () => {
  await pool.query(
    `TRUNCATE appointments, availability_windows, resources, services, businesses
     RESTART IDENTITY CASCADE`,
  );
  const biz = await pool.query(
    `INSERT INTO businesses (name, slug, timezone)
     VALUES ('Test Salon', 'test-salon', 'America/New_York') RETURNING id`,
  );
  businessId = Number(biz.rows[0].id);
  const other = await pool.query(
    `INSERT INTO businesses (name, slug, timezone)
     VALUES ('Other Shop', 'other-shop', 'America/New_York') RETURNING id`,
  );
  otherBusinessId = Number(other.rows[0].id);
  const svc = await pool.query(
    `INSERT INTO services (business_id, name, duration_minutes, price_cents)
     VALUES ($1, 'Haircut', 60, 4500) RETURNING id`,
    [businessId],
  );
  serviceId = Number(svc.rows[0].id);
  const res = await pool.query(
    `INSERT INTO resources (business_id, name) VALUES ($1, 'Alex') RETURNING id`,
    [businessId],
  );
  resourceId = Number(res.rows[0].id);
  // Tuesday (weekday 2) 09:00-17:00 local.
  await pool.query(
    `INSERT INTO availability_windows (resource_id, weekday, start_time, end_time)
     VALUES ($1, 2, '09:00', '17:00')`,
    [resourceId],
  );
});

const holdAt = (startsAt: Date, key?: string) =>
  createHold({
    businessId,
    serviceId,
    resourceId,
    customerName: "Pat",
    customerEmail: "pat@example.com",
    startsAt,
    idempotencyKey: key,
  });

describe("availability", () => {
  it("offers every hourly slot in the window on an empty day", async () => {
    const slots = await getAvailability(businessId, resourceId, serviceId, DATE);
    expect(slots).toHaveLength(8);
    expect(slots[0].startsAt.toISOString()).toBe("2026-12-08T14:00:00.000Z");
    expect(slots[7].startsAt.toISOString()).toBe("2026-12-08T21:00:00.000Z");
  });

  it("removes a booked slot but keeps its neighbours", async () => {
    const appt = await holdAt(at(15)); // 10:00 local
    await confirmAppointment(appt.id);
    const slots = await getAvailability(businessId, resourceId, serviceId, DATE);
    const starts = slots.map((s) => s.startsAt.toISOString());
    expect(starts).toHaveLength(7);
    expect(starts).not.toContain("2026-12-08T15:00:00.000Z");
    expect(starts).toContain("2026-12-08T14:00:00.000Z");
    expect(starts).toContain("2026-12-08T16:00:00.000Z");
  });

  it("offers no slots on a day with no availability window", async () => {
    const sunday = await getAvailability(businessId, resourceId, serviceId, "2026-12-06");
    expect(sunday).toHaveLength(0);
  });
});

describe("booking correctness", () => {
  it("rejects an overlapping hold", async () => {
    await holdAt(at(15));
    await expect(holdAt(at(15, 30))).rejects.toBeInstanceOf(SlotUnavailableError);
  });

  it("allows back-to-back appointments (end == start)", async () => {
    await holdAt(at(15));
    const next = await holdAt(at(16));
    expect(next.status).toBe("HELD");
  });

  it("16 parallel holds for the same slot produce exactly one winner", async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 16 }, () => holdAt(at(15))),
    );
    const ok = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(ok).toHaveLength(1);
    expect(rejected).toHaveLength(15);
    for (const r of rejected) {
      expect((r as PromiseRejectedResult).reason).toBeInstanceOf(SlotUnavailableError);
    }
    const count = await pool.query(
      `SELECT count(*)::int AS n FROM appointments
       WHERE resource_id = $1 AND status IN ('HELD','CONFIRMED')`,
      [resourceId],
    );
    expect(count.rows[0].n).toBe(1);
  });

  it("10 parallel holds with the same idempotency key create one appointment", async () => {
    const results = await Promise.all(
      Array.from({ length: 10 }, () => holdAt(at(15), "key-abc")),
    );
    const ids = new Set(results.map((a) => a.id));
    expect(ids.size).toBe(1);
    const count = await pool.query(
      `SELECT count(*)::int AS n FROM appointments WHERE idempotency_key = 'key-abc'`,
    );
    expect(count.rows[0].n).toBe(1);
  });

  it("an expired hold frees its slot and can no longer be confirmed", async () => {
    const stale = await holdAt(at(15));
    await pool.query(
      `UPDATE appointments SET hold_expires_at = now() - interval '1 minute' WHERE id = $1`,
      [stale.id],
    );
    await expect(confirmAppointment(stale.id)).rejects.toBeInstanceOf(HoldExpiredError);
    const fresh = await holdAt(at(15));
    expect(fresh.status).toBe("HELD");
    const row = await pool.query(`SELECT status FROM appointments WHERE id = $1`, [stale.id]);
    expect(row.rows[0].status).toBe("EXPIRED");
  });

  it("cancelling frees the slot for someone else", async () => {
    const appt = await holdAt(at(15));
    await confirmAppointment(appt.id);
    await cancelAppointment(appt.id);
    const again = await holdAt(at(15));
    expect(again.status).toBe("HELD");
  });

  it("reschedule moves the appointment and frees the old slot", async () => {
    const appt = await holdAt(at(15));
    await confirmAppointment(appt.id);
    const moved = await rescheduleAppointment(appt.id, at(18));
    expect(moved.startsAt.toISOString()).toBe("2026-12-08T18:00:00.000Z");
    expect(moved.status).toBe("CONFIRMED");
    const slots = await getAvailability(businessId, resourceId, serviceId, DATE);
    const starts = slots.map((s) => s.startsAt.toISOString());
    expect(starts).toContain("2026-12-08T15:00:00.000Z");
    expect(starts).not.toContain("2026-12-08T18:00:00.000Z");
  });

  it("reschedule onto a taken slot fails and leaves the original untouched", async () => {
    const first = await holdAt(at(15));
    await confirmAppointment(first.id);
    const second = await holdAt(at(16));
    await confirmAppointment(second.id);
    await expect(rescheduleAppointment(first.id, at(16))).rejects.toBeInstanceOf(
      SlotUnavailableError,
    );
    const row = await pool.query(
      `SELECT status, starts_at FROM appointments WHERE id = $1`,
      [first.id],
    );
    expect(row.rows[0].status).toBe("CONFIRMED");
    expect(new Date(row.rows[0].starts_at).toISOString()).toBe(
      "2026-12-08T15:00:00.000Z",
    );
  });

  it("does not let one business book another business's service", async () => {
    await expect(
      createHold({
        businessId: otherBusinessId,
        serviceId,
        resourceId,
        customerName: "Mallory",
        customerEmail: "m@example.com",
        startsAt: at(15),
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});
