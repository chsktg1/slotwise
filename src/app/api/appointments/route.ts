import { NextRequest, NextResponse } from "next/server";
import {
  cancelAppointment,
  confirmAppointment,
  createHold,
  HoldExpiredError,
  listAppointments,
  NotFoundError,
  rescheduleAppointment,
  SlotUnavailableError,
} from "@/lib/booking";

function errorResponse(err: unknown) {
  if (err instanceof SlotUnavailableError) {
    return NextResponse.json({ error: err.message }, { status: 409 });
  }
  if (err instanceof HoldExpiredError) {
    return NextResponse.json({ error: err.message }, { status: 410 });
  }
  if (err instanceof NotFoundError) {
    return NextResponse.json({ error: err.message }, { status: 404 });
  }
  throw err;
}

export async function GET(req: NextRequest) {
  const businessId = Number(req.nextUrl.searchParams.get("businessId"));
  if (!businessId) {
    return NextResponse.json({ error: "businessId is required" }, { status: 400 });
  }
  const appointments = await listAppointments(businessId);
  return NextResponse.json({ appointments });
}

/** POST /api/appointments — place a hold. Body: { action?: "hold", ... } */
export async function POST(req: NextRequest) {
  const body = (await req.json()) as Record<string, unknown>;
  try {
    const appt = await createHold({
      businessId: Number(body.businessId),
      serviceId: Number(body.serviceId),
      resourceId: Number(body.resourceId),
      customerName: String(body.customerName ?? ""),
      customerEmail: String(body.customerEmail ?? ""),
      startsAt: new Date(String(body.startsAt)),
      idempotencyKey: body.idempotencyKey ? String(body.idempotencyKey) : undefined,
    });
    return NextResponse.json({ appointment: appt }, { status: 201 });
  } catch (err) {
    return errorResponse(err);
  }
}

/** PATCH /api/appointments — { id, action: "confirm" | "cancel" | "reschedule", newStartsAt? } */
export async function PATCH(req: NextRequest) {
  const body = (await req.json()) as Record<string, unknown>;
  const id = Number(body.id);
  try {
    if (body.action === "confirm") {
      return NextResponse.json({ appointment: await confirmAppointment(id) });
    }
    if (body.action === "cancel") {
      return NextResponse.json({ appointment: await cancelAppointment(id) });
    }
    if (body.action === "reschedule") {
      const appt = await rescheduleAppointment(id, new Date(String(body.newStartsAt)));
      return NextResponse.json({ appointment: appt });
    }
    return NextResponse.json({ error: "unknown action" }, { status: 400 });
  } catch (err) {
    return errorResponse(err);
  }
}
