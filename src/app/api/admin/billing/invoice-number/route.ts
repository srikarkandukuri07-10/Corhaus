import { NextResponse } from "next/server";
import { requireStaff } from "@/lib/rbac";

/** Takes the next invoice number. Null when no invoice settings are saved. */
export async function POST() {
  const auth = await requireStaff("billing.create");
  if (!auth.ok) return auth.response;
  const { data, error } = await auth.service.rpc("take_next_invoice_number");
  if (error) {
    console.error("[billing/invoice-number]", error.message);
    return NextResponse.json({ error: "Couldn't create an invoice number." }, { status: 500 });
  }
  return NextResponse.json({ invoiceNumber: data ?? null });
}
