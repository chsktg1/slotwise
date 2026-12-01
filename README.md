# Slotwise

A multi-tenant appointment booking platform built with **Next.js (App Router),
TypeScript, React, and PostgreSQL**. Businesses define services and staff
("resources") with weekly availability windows in their own IANA timezone;
customers place a short-lived hold on a slot and confirm it.

The interesting problem in booking software is not the CRUD, it is the race:
two customers hitting "book" on the same slot at the same moment. Slotwise
makes double-booking **impossible at the database level** and proves it with
concurrency tests against a real PostgreSQL server.

## How double-booking is prevented

`appointments` carries a PostgreSQL **exclusion constraint** (btree_gist):

```sql
EXCLUDE USING gist (
  resource_id WITH =,
  tstzrange(starts_at, ends_at) WITH &&
) WHERE (status IN ('HELD','CONFIRMED'))
```

For any resource, no two active appointments may overlap in time, no matter
how application code races. On top of that:

- **Holds with expiry.** A booking starts as a 10-minute HELD appointment.
  Expired holds are flipped to EXPIRED (lazily, inside the next transaction
  that touches the resource) and their slots become bookable again.
- **Idempotent booking.** Repeating a hold with the same idempotency key
  returns the original appointment, including under a concurrent race with
  the same key.
- **Atomic reschedule.** Moving an appointment cancels the old slot and takes
  the new one in a single transaction; if the new slot is taken, everything
  rolls back and the original appointment is untouched.
- **Timezone-correct availability.** Windows are stored as local wall-clock
  times; slot computation converts through the business timezone with Intl,
  correctly across DST transitions (EST/EDT covered by tests).

## Verified behavior (integration tests, real PostgreSQL 16)

17 tests, all passing, run twice including a clean rebuild
(`rm -rf node_modules && npm install`):

- 16 parallel holds for the same slot produce **exactly 1 winner** and 15
  clean `SlotUnavailableError` rejections; exactly 1 active row in the table.
- 10 parallel holds with the same idempotency key create **exactly 1**
  appointment and all return its id.
- An expired hold frees its slot and can no longer be confirmed.
- Reschedule onto a taken slot fails and leaves the original appointment
  byte-for-byte intact; reschedule onto a free slot frees the old slot.
- Back-to-back appointments (end == start) are allowed; overlapping ones are
  not; one business cannot book another business's service.
- Availability math: full window on an empty day, booked slot removed with
  neighbours intact, no slots on days without a window.
- Timezone helpers: EST and EDT conversions and the spring-forward DST day.
- HTTP smoke test against the production build: availability, hold creation,
  and a 409 for an overlapping booking all verified end to end.

## Layout

- `src/lib/booking.ts` — the booking service (holds, confirm, cancel,
  reschedule, availability). All correctness rules live here and in the schema.
- `src/lib/schema.ts` — DDL, including the exclusion constraint.
- `src/lib/tz.ts` — dependency-free IANA timezone conversion via Intl.
- `src/app/api/` — Next.js route handlers (`/api/availability`,
  `/api/appointments`).
- `src/app/page.tsx` — a small booking UI for the seeded demo business.
- `tests/` — Vitest integration tests against real PostgreSQL.

## Run it

```bash
# PostgreSQL 16 reachable over the local Unix socket (or set DATABASE_URL)
npm install
DATABASE_URL=postgres://root@/slotwise_dev?host=/var/run/postgresql npm run migrate
DATABASE_URL=postgres://root@/slotwise_dev?host=/var/run/postgresql npm run seed
npm run dev        # or: npm run build && npm start
npm test           # uses the slotwise_test database (see vitest.config.ts)
```

## Honest limits

- Tests exercise the service layer and route logic against real PostgreSQL;
  they do not drive a browser. The HTTP layer was verified with a manual
  smoke test against the production build, not by automated end-to-end tests.
- No authentication or authorization: any caller who knows a business id can
  list or cancel its appointments. A production version needs tenant auth
  before anything else.
- No payments, no email/SMS reminders, no calendar sync, no waitlist.
- Hold expiry is lazy (on next touch of the resource), not a background
  sweeper; a slot held by an abandoned hold stays blocked until the resource
  is touched again or the hold is read through availability.
- Availability steps in whole service durations from the window start; it
  does not offer arbitrary start times or buffer times between appointments.
- Single-instance assumption for the app server is fine (all invariants are
  in the database), but there is no rate limiting.
