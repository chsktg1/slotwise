import { NextRequest, NextResponse } from "next/server";
import { getAvailability, NotFoundError } from "@/lib/booking";

export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const businessId = Number(q.get("businessId"));
  const resourceId = Number(q.get("resourceId"));
  const serviceId = Number(q.get("serviceId"));
  const date = q.get("date") ?? "";
  if (!businessId || !resourceId || !serviceId || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return NextResponse.json(
      { error: "businessId, resourceId, serviceId and date (YYYY-MM-DD) are required" },
      { status: 400 },
    );
  }
  try {
    const slots = await getAvailability(businessId, resourceId, serviceId, date);
    return NextResponse.json({
      slots: slots.map((s) => ({
        startsAt: s.startsAt.toISOString(),
        endsAt: s.endsAt.toISOString(),
      })),
    });
  } catch (err) {
    if (err instanceof NotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 });
    }
    throw err;
  }
}
