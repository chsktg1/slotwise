import type { PoolClient } from "pg";
import { pool } from "./db";
import { localToUtc, localWeekday } from "./tz";

export type AppointmentStatus = "HELD" | "CONFIRMED" | "CANCELLED" | "EXPIRED";

export interface Appointment {
  id: number;
  businessId: number;
  serviceId: number;
  resourceId: number;
  customerName: string;
  customerEmail: string;
  startsAt: Date;
  endsAt: Date;
  status: AppointmentStatus;
  holdExpiresAt: Date | null;
  idempotencyKey: string | null;
}

export class SlotUnavailableError extends Error {
  constructor(message = "slot is not available") {
    super(message);
    this.name = "SlotUnavailableError";
  }
}

export class NotFoundError extends Error {
  constructor(message = "not found") {
    super(message);
    this.name = "NotFoundError";
  }
}

export class HoldExpiredError extends Error {
  constructor(message = "hold has expired") {
    super(message);
    this.name = "HoldExpiredError";
  }
}

const HOLD_MINUTES = 10;

function rowToAppointment(r: Record<string, unknown>): Appointment {
  return {
    id: Number(r.id),
    businessId: Number(r.business_id),
    serviceId: Number(r.service_id),
    resourceId: Number(r.resource_id),
    customerName: String(r.customer_name),
    customerEmail: String(r.customer_email),
    startsAt: new Date(r.starts_at as string),
    endsAt: new Date(r.ends_at as string),
    status: r.status as AppointmentStatus,
    holdExpiresAt: r.hold_expires_at ? new Date(r.hold_expires_at as string) : null,
    idempotencyKey: (r.idempotency_key as string | null) ?? null,
  };
}

const SELECT_APPT = `
  SELECT id, business_id, service_id, resource_id, customer_name, customer_email,
         starts_at, ends_at, status, hold_expires_at, idempotency_key
  FROM appointments`;

/** Flip this resource's stale holds to EXPIRED so their slots free up. */
async function expireStaleHolds(client: PoolClient, resourceId: number): Promise<void> {
  await client.query(
    `UPDATE appointments SET status = 'EXPIRED'
     WHERE resource_id = $1 AND status = 'HELD' AND hold_expires_at <= now()`,
    [resourceId],
  );
}

async function serviceDuration(
  client: PoolClient,
  businessId: number,
  serviceId: number,
): Promise<number> {
  const res = await client.query(
    `SELECT duration_minutes FROM services WHERE id = $1 AND business_id = $2`,
    [serviceId, businessId],
  );
  if (res.rowCount === 0) throw new NotFoundError("service not found for business");
  return Number(res.rows[0].duration_minutes);
}

export interface HoldRequest {
  businessId: number;
  serviceId: number;
  resourceId: number;
  customerName: string;
  customerEmail: string;
  startsAt: Date;
  idempotencyKey?: string;
}

/**
 * Place a time-boxed hold on a slot. Concurrency-safe: the exclusion
 * constraint in the schema makes double-booking impossible at the database
 * level; a losing transaction surfaces as SlotUnavailableError.
 * Idempotent: repeating the same idempotency key returns the original hold.
 */
export async function createHold(req: HoldRequest): Promise<Appointment> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await expireStaleHolds(client, req.resourceId);

    if (req.idempotencyKey) {
      const existing = await client.query(
        `${SELECT_APPT} WHERE business_id = $1 AND idempotency_key = $2`,
        [req.businessId, req.idempotencyKey],
      );
      if (existing.rowCount && existing.rowCount > 0) {
        await client.query("COMMIT");
        return rowToAppointment(existing.rows[0]);
      }
    }

    const duration = await serviceDuration(client, req.businessId, req.serviceId);
    const endsAt = new Date(req.startsAt.getTime() + duration * 60_000);

    try {
      const inserted = await client.query(
        `INSERT INTO appointments
           (business_id, service_id, resource_id, customer_name, customer_email,
            starts_at, ends_at, status, hold_expires_at, idempotency_key)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'HELD', now() + ($8 || ' minutes')::interval, $9)
         RETURNING id, business_id, service_id, resource_id, customer_name,
                   customer_email, starts_at, ends_at, status, hold_expires_at,
                   idempotency_key`,
        [
          req.businessId,
          req.serviceId,
          req.resourceId,
          req.customerName,
          req.customerEmail,
          req.startsAt.toISOString(),
          endsAt.toISOString(),
          String(HOLD_MINUTES),
          req.idempotencyKey ?? null,
        ],
      );
      await client.query("COMMIT");
      return rowToAppointment(inserted.rows[0]);
    } catch (err) {
      await client.query("ROLLBACK");
      const code = (err as { code?: string }).code;
      if (req.idempotencyKey && (code === "23P01" || code === "23505")) {
        // A concurrent request with the same idempotency key won the race
        // (its row blocks the slot and/or the unique key). Return its row
        // once it commits; retry briefly to ride out the commit window.
        for (let attempt = 0; attempt < 20; attempt++) {
          const winner = await pool.query(
            `${SELECT_APPT} WHERE business_id = $1 AND idempotency_key = $2`,
            [req.businessId, req.idempotencyKey],
          );
          if (winner.rowCount && winner.rowCount > 0) {
            return rowToAppointment(winner.rows[0]);
          }
          await new Promise((r) => setTimeout(r, 25));
        }
      }
      if (code === "23P01") throw new SlotUnavailableError();
      throw err;
    }
  } finally {
    client.release();
  }
}

/** Confirm a held appointment before its hold expires. */
export async function confirmAppointment(id: number): Promise<Appointment> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const found = await client.query(`${SELECT_APPT} WHERE id = $1 FOR UPDATE`, [id]);
    if (found.rowCount === 0) throw new NotFoundError("appointment not found");
    const appt = rowToAppointment(found.rows[0]);
    await expireStaleHolds(client, appt.resourceId);
    const after = await client.query(`${SELECT_APPT} WHERE id = $1`, [id]);
    const current = rowToAppointment(after.rows[0]);
    if (current.status === "EXPIRED") throw new HoldExpiredError();
    if (current.status !== "HELD") {
      throw new SlotUnavailableError(`cannot confirm a ${current.status} appointment`);
    }
    const updated = await client.query(
      `UPDATE appointments SET status = 'CONFIRMED', hold_expires_at = NULL
       WHERE id = $1 RETURNING id, business_id, service_id, resource_id,
         customer_name, customer_email, starts_at, ends_at, status,
         hold_expires_at, idempotency_key`,
      [id],
    );
    await client.query("COMMIT");
    return rowToAppointment(updated.rows[0]);
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/** Cancel an appointment; its slot becomes bookable again immediately. */
export async function cancelAppointment(id: number): Promise<Appointment> {
  const res = await pool.query(
    `UPDATE appointments SET status = 'CANCELLED'
     WHERE id = $1 AND status IN ('HELD','CONFIRMED')
     RETURNING id, business_id, service_id, resource_id, customer_name,
       customer_email, starts_at, ends_at, status, hold_expires_at, idempotency_key`,
    [id],
  );
  if (res.rowCount === 0) throw new NotFoundError("active appointment not found");
  return rowToAppointment(res.rows[0]);
}

/**
 * Move an appointment to a new start time atomically: the new slot is booked
 * and the old one released in a single transaction. If the new slot is taken,
 * the whole transaction rolls back and the original appointment is untouched.
 */
export async function rescheduleAppointment(
  id: number,
  newStartsAt: Date,
): Promise<Appointment> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const found = await client.query(`${SELECT_APPT} WHERE id = $1 FOR UPDATE`, [id]);
    if (found.rowCount === 0) throw new NotFoundError("appointment not found");
    const original = rowToAppointment(found.rows[0]);
    await expireStaleHolds(client, original.resourceId);
    const fresh = await client.query(`${SELECT_APPT} WHERE id = $1`, [id]);
    const current = rowToAppointment(fresh.rows[0]);
    if (current.status === "EXPIRED") throw new HoldExpiredError();
    if (current.status !== "HELD" && current.status !== "CONFIRMED") {
      throw new SlotUnavailableError(`cannot reschedule a ${current.status} appointment`);
    }
    const duration = await serviceDuration(client, original.businessId, original.serviceId);
    const newEndsAt = new Date(newStartsAt.getTime() + duration * 60_000);

    // Release the old slot inside this transaction, then take the new one.
    // If the insert violates the exclusion constraint, the rollback restores
    // the original appointment exactly as it was.
    await client.query(`UPDATE appointments SET status = 'CANCELLED' WHERE id = $1`, [id]);
    try {
      const inserted = await client.query(
        `INSERT INTO appointments
           (business_id, service_id, resource_id, customer_name, customer_email,
            starts_at, ends_at, status, hold_expires_at, idempotency_key)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NULL)
         RETURNING id, business_id, service_id, resource_id, customer_name,
           customer_email, starts_at, ends_at, status, hold_expires_at, idempotency_key`,
        [
          original.businessId,
          original.serviceId,
          original.resourceId,
          original.customerName,
          original.customerEmail,
          newStartsAt.toISOString(),
          newEndsAt.toISOString(),
          current.status,
          current.holdExpiresAt ? current.holdExpiresAt.toISOString() : null,
        ],
      );
      await client.query("COMMIT");
      return rowToAppointment(inserted.rows[0]);
    } catch (err) {
      await client.query("ROLLBACK");
      if ((err as { code?: string }).code === "23P01") throw new SlotUnavailableError();
      throw err;
    }
  } finally {
    client.release();
  }
}

export interface FreeSlot {
  startsAt: Date;
  endsAt: Date;
}

/**
 * Compute bookable start times for a resource + service on a local date
 * (YYYY-MM-DD in the business timezone): weekly availability windows minus
 * active appointments, stepped by the service duration.
 */
export async function getAvailability(
  businessId: number,
  resourceId: number,
  serviceId: number,
  localDate: string,
): Promise<FreeSlot[]> {
  const client = await pool.connect();
  try {
    const biz = await client.query(`SELECT timezone FROM businesses WHERE id = $1`, [businessId]);
    if (biz.rowCount === 0) throw new NotFoundError("business not found");
    const timeZone = String(biz.rows[0].timezone);

    const duration = await serviceDuration(client, businessId, serviceId);
    const [y, m, d] = localDate.split("-").map(Number);
    const weekday = localWeekday(y, m, d);

    const windows = await client.query(
      `SELECT start_time, end_time FROM availability_windows
       WHERE resource_id = $1 AND weekday = $2 ORDER BY start_time`,
      [resourceId, weekday],
    );

    const dayStartUtc = localToUtc(timeZone, y, m, d, 0, 0);
    const dayEndUtc = localToUtc(timeZone, y, m, d, 23, 59);
    await expireStaleHolds(client, resourceId);
    const booked = await client.query(
      `SELECT starts_at, ends_at FROM appointments
       WHERE resource_id = $1 AND status IN ('HELD','CONFIRMED')
         AND starts_at < $3 AND ends_at > $2
       ORDER BY starts_at`,
      [resourceId, dayStartUtc.toISOString(), dayEndUtc.toISOString()],
    );
    const busy = booked.rows.map((r) => ({
      start: new Date(r.starts_at as string).getTime(),
      end: new Date(r.ends_at as string).getTime(),
    }));

    const slots: FreeSlot[] = [];
    for (const w of windows.rows) {
      const [sh, sm] = String(w.start_time).split(":").map(Number);
      const [eh, em] = String(w.end_time).split(":").map(Number);
      const windowStart = localToUtc(timeZone, y, m, d, sh, sm).getTime();
      const windowEnd = localToUtc(timeZone, y, m, d, eh, em).getTime();
      for (
        let t = windowStart;
        t + duration * 60_000 <= windowEnd;
        t += duration * 60_000
      ) {
        const slotEnd = t + duration * 60_000;
        const overlaps = busy.some((b) => t < b.end && slotEnd > b.start);
        if (!overlaps) slots.push({ startsAt: new Date(t), endsAt: new Date(slotEnd) });
      }
    }
    return slots;
  } finally {
    client.release();
  }
}

export async function listAppointments(businessId: number): Promise<Appointment[]> {
  const res = await pool.query(
    `${SELECT_APPT} WHERE business_id = $1 ORDER BY starts_at`,
    [businessId],
  );
  return res.rows.map(rowToAppointment);
}
