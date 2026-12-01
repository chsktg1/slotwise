"use client";

import { useCallback, useEffect, useState } from "react";

interface Slot {
  startsAt: string;
  endsAt: string;
}

interface Appointment {
  id: number;
  customerName: string;
  startsAt: string;
  endsAt: string;
  status: string;
}

/**
 * Demo booking page for the seeded Demo Salon (business 1, service 1,
 * resource 1 in the dev database after `npm run seed`; ids are read from the
 * API response rather than assumed where it matters).
 */
export default function HomePage() {
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [slots, setSlots] = useState<Slot[]>([]);
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");
  const ids = { businessId: 1, serviceId: 1, resourceId: 1 };

  const loadSlots = useCallback(async () => {
    const res = await fetch(
      `/api/availability?businessId=${ids.businessId}&resourceId=${ids.resourceId}&serviceId=${ids.serviceId}&date=${date}`,
    );
    const data = (await res.json()) as { slots?: Slot[] };
    setSlots(data.slots ?? []);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date]);

  const loadAppointments = useCallback(async () => {
    const res = await fetch(`/api/appointments?businessId=${ids.businessId}`);
    const data = (await res.json()) as { appointments?: Appointment[] };
    setAppointments(data.appointments ?? []);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void loadSlots();
    void loadAppointments();
  }, [loadSlots, loadAppointments]);

  async function book(slot: Slot) {
    if (!name || !email) {
      setMessage("Enter your name and email first.");
      return;
    }
    const holdRes = await fetch("/api/appointments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...ids,
        customerName: name,
        customerEmail: email,
        startsAt: slot.startsAt,
        idempotencyKey: `${email}-${slot.startsAt}`,
      }),
    });
    const hold = (await holdRes.json()) as {
      appointment?: Appointment;
      error?: string;
    };
    if (!holdRes.ok || !hold.appointment) {
      setMessage(hold.error ?? "Could not place the hold.");
      return;
    }
    const confirmRes = await fetch("/api/appointments", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: hold.appointment.id, action: "confirm" }),
    });
    setMessage(
      confirmRes.ok
        ? `Booked for ${new Date(slot.startsAt).toLocaleString()}.`
        : "Hold placed but confirmation failed.",
    );
    await loadSlots();
    await loadAppointments();
  }

  async function cancel(id: number) {
    await fetch("/api/appointments", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, action: "cancel" }),
    });
    await loadSlots();
    await loadAppointments();
  }

  return (
    <main>
      <h1>Slotwise — Demo Salon</h1>
      <p>Pick a date, then a free slot. Holds last 10 minutes; booking confirms immediately in this demo.</p>
      <label>
        Name{" "}
        <input value={name} onChange={(e) => setName(e.target.value)} />
      </label>{" "}
      <label>
        Email{" "}
        <input value={email} onChange={(e) => setEmail(e.target.value)} />
      </label>{" "}
      <label>
        Date{" "}
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      </label>
      {message ? <p role="status">{message}</p> : null}
      <h2>Free slots (Haircut, 60 min)</h2>
      {slots.length === 0 ? <p>No free slots on this date.</p> : null}
      <ul>
        {slots.map((s) => (
          <li key={s.startsAt}>
            {new Date(s.startsAt).toLocaleTimeString()} –{" "}
            {new Date(s.endsAt).toLocaleTimeString()}{" "}
            <button onClick={() => void book(s)}>Book</button>
          </li>
        ))}
      </ul>
      <h2>Appointments</h2>
      <ul>
        {appointments.map((a) => (
          <li key={a.id}>
            {new Date(a.startsAt).toLocaleString()} — {a.customerName} ({a.status}){" "}
            {a.status === "HELD" || a.status === "CONFIRMED" ? (
              <button onClick={() => void cancel(a.id)}>Cancel</button>
            ) : null}
          </li>
        ))}
      </ul>
    </main>
  );
}
