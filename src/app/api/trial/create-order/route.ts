import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import Razorpay from "razorpay";
import { getUpiPlatformFeePct, platformFeeRupees } from "@/lib/invoiceSettings";
import crypto from "crypto";
import { rateLimit } from "@/lib/rateLimit";
import { getClientIp } from "@/lib/rateLimit";

export async function POST(req: Request) {
  try {
    // Rate limit billable Razorpay order creation: 5/min per IP
    const ip = getClientIp(req);
    const { success, retryAfter } = await rateLimit(ip, "trial_create_order", 5, 60 * 1000);
    if (!success) {
      return NextResponse.json(
        { error: `Too many requests. Please try again after ${retryAfter} seconds.` },
        { status: 429, headers: { "Retry-After": String(retryAfter) } }
      );
    }

    const body = await req.json();
    const { full_name, phone_number, email, class_id, trial_date, trial_time, class_name } = body;

    if (!full_name?.trim() || !phone_number?.trim() || !email?.trim()) {
      return NextResponse.json({ error: "Full Name, Phone and Email are required" }, { status: 400 });
    }
    if (!trial_date || !trial_time) {
      if (!class_id?.trim()) {
        return NextResponse.json({ error: "Please select a date and time slot" }, { status: 400 });
      }
    }
    const cleanPhone = phone_number.replace(/\D/g, "");
    if (cleanPhone.length !== 10) return NextResponse.json({ error: "Phone must be 10 digits" }, { status: 400 });
    if (!/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email.trim())) return NextResponse.json({ error: "Invalid email" }, { status: 400 });

    const service = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { autoRefreshToken: false, persistSession: false } });

    // Validate class or time slot
    let cls: any = null;
    let classTitle = class_name || "Trial Class";
    if (class_id) {
      const { data, error: clsErr } = await service.from("classes").select("id, title, class_date, class_time, max_capacity, is_active, status, location_id").eq("id", class_id).maybeSingle();
      if (clsErr || !data) return NextResponse.json({ error: "Selected class not found" }, { status: 404 });
      if (data.is_active === false || data.status === "cancelled") return NextResponse.json({ error: "Selected class is not available" }, { status: 400 });
      cls = data;
      classTitle = cls.title;
      // Check capacity for existing class
      const { data: bookings } = await service.from("bookings").select("id").eq("class_id", class_id).in("booking_status", ["booked", "confirmed", "checked_in", "completed"]);
      const bookedCount = bookings?.length || 0;
      const maxCap = cls.max_capacity ?? 5;
      if (bookedCount >= maxCap) return NextResponse.json({ error: "Class is full" }, { status: 400 });
    } else if (trial_date && trial_time) {
      // New time-slot flow: no class_id, use the selected date/time directly
      // Check if a class already exists for that slot, if so use it for capacity check
      const { data: existingClass } = await service.from("classes").select("id, max_capacity, location_id").eq("class_date", trial_date).eq("class_time", trial_time + ":00").maybeSingle();
      if (existingClass) {
        const { data: bookings } = await service.from("bookings").select("id").eq("class_id", existingClass.id).in("booking_status", ["booked", "confirmed", "checked_in", "completed"]);
        if (bookings && bookings.length >= (existingClass.max_capacity ?? 5)) return NextResponse.json({ error: "Class is full" }, { status: 400 });
        cls = { id: existingClass.id, title: classTitle, class_date: trial_date, class_time: trial_time };
      } else {
        // No class exists for that slot yet, assume the standard 5 spots (new trial class will be created on verification)
        cls = { id: null, title: classTitle, class_date: trial_date, class_time: trial_time };
      }
    } else {
      return NextResponse.json({ error: "Please select a date and time slot" }, { status: 400 });
    }

    // Check duplicate booking (by email/phone)
    const emailLower = email.trim().toLowerCase();
    if (cls?.id) {
      const { data: existing } = await service.from("trial_members").select("id").or(`email.eq.${emailLower},phone_number.eq.${cleanPhone}`).eq("class_id", cls.id).maybeSingle();
      if (existing) {
        const { data: existingLead } = await service.from("leads").select("id").or(`email.eq.${emailLower},phone_number.eq.${cleanPhone}`).eq("interest", cls.title).maybeSingle();
        if (existingLead) return NextResponse.json({ error: "You have already booked this trial" }, { status: 409 });
      }
    } else if (trial_date && trial_time) {
      const { data: existing } = await service.from("trial_members").select("id").or(`email.eq.${emailLower},phone_number.eq.${cleanPhone}`).eq("trial_date", trial_date).eq("trial_time", trial_time).maybeSingle();
      if (existing) return NextResponse.json({ error: "You have already booked this trial" }, { status: 409 });
    }

    // Determine trial fee server-side - look up Trial Session plan or use 500 INR.
    // Branch: the selected class's branch when class_id is given, else an
    // optional validated ?branch slug, else the Main branch.
    let feeBranchId: string | null = (cls as any)?.location_id || null;
    if (!feeBranchId) {
      const slug = typeof body.branch === "string" ? body.branch.trim().toLowerCase() : "";
      if (slug) {
        const { data: loc } = await service.from("locations").select("id").eq("slug", slug).eq("status", "active").maybeSingle();
        if (loc) feeBranchId = loc.id;
      }
    }
    if (!feeBranchId) {
      const { data: main } = await service.from("locations").select("id").eq("slug", "main-studio").maybeSingle();
      if (main) feeBranchId = main.id;
    }
    let amountPaise = 50000; // default 500 INR
    let trialPlanQuery = service.from("billing_plan_items").select("price").ilike("name", "%Trial Session%").eq("is_active", true);
    if (feeBranchId) trialPlanQuery = trialPlanQuery.eq("location_id", feeBranchId);
    const { data: trialPlan } = await trialPlanQuery.maybeSingle();
    if (trialPlan && trialPlan.price) {
      amountPaise = Math.round(Number(trialPlan.price) * 100);
    }

    // Platform Fee (Settings → Platform Fee, UPI %): the trial checkout shows
    // payment methods inside Razorpay, so the order collects the UPI fee on
    // top of the trial price. The breakdown travels in the order notes so
    // fulfilment/invoicing can itemise it without trusting the browser.
    const baseAmountPaise = amountPaise;
    const platformFeePct = await getUpiPlatformFeePct();
    const platformFeeAmountRupees = platformFeeRupees(baseAmountPaise / 100, platformFeePct);
    const platformFeePaise = Math.round(platformFeeAmountRupees * 100);
    amountPaise = baseAmountPaise + platformFeePaise;

    const keyId = process.env.RAZORPAY_KEY_ID;
    const keySecret = process.env.RAZORPAY_KEY_SECRET;
    if (!keyId || !keySecret) return NextResponse.json({ error: "Payment not configured" }, { status: 500 });

    const razorpay = new Razorpay({ key_id: keyId, key_secret: keySecret });

    const receipt = `trial_${Date.now()}_${cleanPhone.slice(-4)}`;
    const order = await razorpay.orders.create({
      amount: amountPaise,
      currency: "INR",
      receipt,
      // Everything the webhook needs to fulfil this order on its own, if the
      // customer's browser never reports back after paying (closed tab, lost
      // signal, failed verify request). Without class_id the date/time must be
      // present too, otherwise the booked slot is unrecoverable.
      notes: {
        full_name: full_name.trim(),
        email: emailLower,
        phone: cleanPhone,
        class_id: class_id || "",
        class_title: cls.title,
        trial_date: cls.class_date || trial_date || "",
        trial_time: cls.class_time || trial_time || "",
        platform_fee_pct: String(platformFeePct),
        platform_fee_amount: platformFeeAmountRupees.toFixed(2),
        ...(feeBranchId ? { branch_id: feeBranchId } : {}),
      },
    });

    // Store pending trial with order id for idempotency (optional - we can store in a separate table or just rely on verification)
    // For now, we don't create the trial yet - it will be created after verification

    return NextResponse.json({
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      keyId,
      baseAmountPaise,
      platformFeePct,
      platformFeePaise,
    });
  } catch (err: any) {
    // Log enough to diagnose without leaking anything to the caller. A bare
    // "Internal server error" made a 401 Authentication failure indistinguishable
    // from a code bug; statusCode + provider description is what actually tells
    // them whether the keys, the account, or the request are at fault.
    const status = err?.statusCode ?? err?.response?.statusCode ?? null;
    const providerCode = err?.error?.code ?? err?.response?.data?.error?.code ?? null;
    const providerDesc =
      err?.error?.description ??
      err?.response?.data?.error?.description ??
      err?.message ??
      "unknown";
    // Read straight from env: keyId/keySecret are declared inside the try block
    // and are not in scope here. Values are never logged.
    const envKeyId = process.env.RAZORPAY_KEY_ID || "";
    const envKeySecret = process.env.RAZORPAY_KEY_SECRET || "";
    console.error(
      `[create-order] FAILED status=${status ?? "n/a"} providerCode=${providerCode ?? "n/a"} ` +
        `keyIdMode=${
          envKeyId.startsWith("rzp_live_")
            ? "live"
            : envKeyId.startsWith("rzp_test_")
              ? "test"
              : "missing-or-unknown"
        } ` +
        `keyIdHasWhitespace=${envKeyId !== envKeyId.trim()} ` +
        `secretHasWhitespace=${envKeySecret !== envKeySecret.trim()} ` +
        `detail=${providerDesc}`
    );
    if (err?.stack) console.error("[create-order] stack:", err.stack);

    // The response stays generic: this is a public unauthenticated endpoint and
    // provider detail must not leak to callers.
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
