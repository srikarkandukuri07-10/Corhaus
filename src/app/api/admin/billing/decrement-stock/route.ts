import { NextResponse } from "next/server";
import { getLocationAccess, locationDenied, resolveActiveLocation } from "@/lib/location";
import { requireStaff } from "@/lib/rbac";

export async function POST(req: Request) {
  try {
    const auth = await requireStaff("billing.create");
    if (!auth.ok) return auth.response;
    const locationId = resolveActiveLocation(await getLocationAccess(auth.user), req);
    if (!locationId) return locationDenied();

    const body = await req.json();
    const items: { id: string; quantity: number }[] = body.items || [];
    if (!Array.isArray(items) || items.length === 0) {
      return NextResponse.json({ success: true, updated: [] });
    }

    const { service } = auth;
    const updated: { id: string; oldStock: number | null; newStock: number | null }[] = [];

    for (const item of items) {
      // A negative quantity would add stock instead of removing it.
      if (!item.id || !Number.isInteger(item.quantity) || item.quantity <= 0) continue;

      const { data: current, error: getErr } = await service
        .from("billing_plan_items")
        .select("id, name, stock_quantity")
        .eq("id", item.id)
        .eq("location_id", locationId)
        .maybeSingle();

      if (getErr || !current) continue;

      if (current.stock_quantity !== null && current.stock_quantity !== undefined) {
        const newStock = Math.max(0, current.stock_quantity - item.quantity);
        const { error: updErr } = await service
          .from("billing_plan_items")
          .update({ stock_quantity: newStock })
          .eq("id", item.id);

        if (!updErr) {
          updated.push({ id: item.id, oldStock: current.stock_quantity, newStock });
        }
      }
    }

    return NextResponse.json({ success: true, updated });
  } catch (err: any) {
    console.error("Error in decrement-stock:", err);
    return NextResponse.json({ error: err.message || "Failed to update stock" }, { status: 500 });
  }
}
