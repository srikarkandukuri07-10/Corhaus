import { emailPattern } from "@/lib/email-match";
import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import crypto from "crypto";
import Razorpay from "razorpay";
import { rateLimit, getClientIp } from "@/lib/rateLimit";
import { ensureTrialInvoice, ensureClassForTrialSlot } from "@/lib/razorpay/trialFulfilment";

export async function POST(req: Request) {
  try {
    // Rate limit billable payment verification (Razorpay API call): 10/min per IP
    const ip = getClientIp(req);
    const { success, retryAfter } = await rateLimit(ip, "trial_verify_payment", 10, 60 * 1000);
    if (!success) {
      return NextResponse.json(
        { error: `Too many requests. Please try again after ${retryAfter} seconds.` },
        { status: 429, headers: { "Retry-After": String(retryAfter) } }
      );
    }

    const body = await req.json();
    const { razorpay_payment_id, razorpay_order_id, razorpay_signature, full_name, phone_number, email, class_id, trial_date, trial_time, class_name } = body;

    if (!razorpay_payment_id || !razorpay_order_id || !razorpay_signature) {
      return NextResponse.json({ error: "Missing payment verification data" }, { status: 400 });
    }
    if (!full_name || !phone_number || !email || (!class_id && (!trial_date || !trial_time))) {
      return NextResponse.json({ error: "Missing booking data" }, { status: 400 });
    }

    const keySecret = process.env.RAZORPAY_KEY_SECRET;
    const keyId = process.env.RAZORPAY_KEY_ID;
    if (!keySecret || !keyId) return NextResponse.json({ error: "Payment not configured" }, { status: 500 });

    // Verify signature
    const expectedSignature = crypto.createHmac("sha256", keySecret).update(`${razorpay_order_id}|${razorpay_payment_id}`).digest("hex");
    const sigOk = (() => {
      const a = Buffer.from(expectedSignature, "utf8");
      const b = Buffer.from(String(razorpay_signature), "utf8");
      return a.length === b.length && crypto.timingSafeEqual(a, b);
    })();
    if (!sigOk) {
      return NextResponse.json({ error: "Payment verification failed" }, { status: 400 });
    }

    // Verify payment status with Razorpay
    const razorpay = new Razorpay({ key_id: keyId, key_secret: keySecret });
    let payment: any;
    try {
      payment = await razorpay.payments.fetch(razorpay_payment_id);
    } catch (e: any) {
      return NextResponse.json({ error: "Failed to verify payment" }, { status: 400 });
    }
    if (payment.status !== "captured" && payment.status !== "authorized") {
      return NextResponse.json({ error: "Payment not captured" }, { status: 400 });
    }
    if (payment.order_id !== razorpay_order_id) {
      return NextResponse.json({ error: "Order mismatch" }, { status: 400 });
    }

    // Platform Fee breakdown recorded on the order at creation time (never
    // trusted from the browser) — used only to itemise the trial invoice.
    let platformFeePct: number | null = null;
    let platformFeeAmount: number | null = null;
    try {
      const ord: any = await razorpay.orders.fetch(razorpay_order_id);
      const pct = Number.parseFloat(ord?.notes?.platform_fee_pct || "");
      const amt = Number.parseFloat(ord?.notes?.platform_fee_amount || "");
      if (Number.isFinite(pct)) platformFeePct = pct;
      if (Number.isFinite(amt)) platformFeeAmount = amt;
    } catch {}

    const service = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { autoRefreshToken: false, persistSession: false } });

    // Idempotency: check if this payment already created a trial
    try {
      const { data: existingByPayment } = await service.from("trial_members").select("id").eq("razorpay_payment_id", razorpay_payment_id).maybeSingle();
      if (existingByPayment) {
        // Trial exists — still guarantee its invoice exists (older rows predate invoicing)
        const invoiceId = await ensureTrialInvoice(service, {
          trialId: existingByPayment.id,
          fullName: (full_name as string).trim(),
          email: (email as string).trim().toLowerCase(),
          phone: (phone_number as string).replace(/\D/g, ""),
          amountRupees: payment.amount ? Number(payment.amount) / 100 : null,
          paymentId: razorpay_payment_id,
          orderId: razorpay_order_id,
          platformFeePct,
          platformFeeAmount,
        });
        return NextResponse.json({ success: true, message: "Trial already booked", trialId: existingByPayment.id, invoiceId });
      }
    } catch {}

    // Check by razorpay_payment_id if we store it (we will store in notes or a separate field - for now check trial_members with same email+class)
    // Also check leads
    const cleanPhoneEarly = (phone_number as string).replace(/\D/g, "");
    const emailLowerEarly = (email as string).trim().toLowerCase();
    const { data: existingLead } = await service.from("leads").select("id").eq("email", emailLowerEarly).maybeSingle();
    // Simplify idempotency: check if there's already a trial for this email from the last hour
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const { data: recentTrial } = await service.from("trial_members").select("id").eq("email", emailLowerEarly).gte("created_at", oneHourAgo).maybeSingle();
    if (recentTrial) {
      const invoiceId = await ensureTrialInvoice(service, {
        trialId: recentTrial.id,
        fullName: (full_name as string).trim(),
        email: emailLowerEarly,
        phone: cleanPhoneEarly,
        classTitle: (class_name as string) || null,
        classDate: (trial_date as string) || null,
        amountRupees: payment.amount ? Number(payment.amount) / 100 : null,
        paymentId: razorpay_payment_id,
        orderId: razorpay_order_id,
        platformFeePct,
        platformFeeAmount,
      });
      return NextResponse.json({ success: true, message: "Trial already booked", trialId: recentTrial.id, invoiceId });
    }

    // Resolve class: existing class_id OR date+time slot (new trial slots like Morning/Evening Reformer)
    let cls: any = null;
    if (class_id) {
      const { data } = await service.from("classes").select("id, title, instructor, class_date, class_time, max_capacity, location_id").eq("id", class_id).maybeSingle();
      if (!data) return NextResponse.json({ error: "Class not found" }, { status: 404 });
      cls = data;
    } else {
      // Slot flow: find existing class for that date+time, else build a virtual one
      const timeWithSecs = (trial_date as string) && (trial_time as string).length === 5 ? `${trial_time}:00` : trial_time;
      const { data: slotClass } = await service.from("classes").select("id, title, instructor, class_date, class_time, max_capacity, location_id").eq("class_date", trial_date).eq("class_time", timeWithSecs).maybeSingle();
      if (slotClass) {
        cls = slotClass;
      } else {
        const isEvening = ["16", "17", "18", "19"].some((h) => (trial_time as string).startsWith(h));
        const derivedTitle = (class_name as string) || (isEvening ? "Evening Reformer Group Class" : "Morning Reformer Group Class");
        const { data: staffCandidates } = await service.from("staff_members").select("id, full_name, role, designation, specialization").eq("employment_status", "Active").order("full_name").limit(50);
        const staffRow = (staffCandidates || []).find((s: any) => {
          const role = (s.role || "").toLowerCase();
          const desig = (s.designation || "").toLowerCase();
          const spec = (s.specialization || "").toLowerCase();
          return role.includes("trainer") || desig.includes("trainer") || spec.includes("trainer") || desig.includes("instructor") || role.includes("instructor");
        }) || null;
        let slotBranchId: string | null = null;
        try {
          const slug = typeof body.branch === "string" ? body.branch.trim().toLowerCase() : "";
          if (slug) {
            const { data: loc } = await service.from("locations").select("id").eq("slug", slug).eq("status", "active").maybeSingle();
            if (loc) slotBranchId = loc.id;
          }
        } catch {}
        const realCls = await ensureClassForTrialSlot(service, {
          trialDate: trial_date as string,
          trialTime: timeWithSecs,
          classTitle: derivedTitle,
          branchId: slotBranchId,
          instructorName: staffRow?.full_name || "Staff",
        });
        cls = realCls || { id: null, title: derivedTitle, instructor: staffRow?.full_name || "Staff", instructor_id: staffRow?.id || null, class_date: trial_date, class_time: timeWithSecs, max_capacity: 10 };
        if (realCls && staffRow && !cls.instructor_id) cls.instructor_id = staffRow.id;
      }
    }

    if (cls?.id) {
      const { data: bookings } = await service.from("bookings").select("id").eq("class_id", cls.id).in("booking_status", ["booked", "confirmed", "checked_in", "completed"]);
      const { data: trialRows } = await service.from("trial_members").select("id").or(`class_id.eq.${cls.id},and(trial_date.eq.${cls.class_date},trial_time.eq.${cls.class_time})`).in("status", ["Scheduled", "Attended"]);
      if ((bookings?.length || 0) + (trialRows?.length || 0) >= (cls.max_capacity ?? 10)) {
        return NextResponse.json({ error: "Class is now full" }, { status: 400 });
      }
    }

    // Fulfill: create trial member and booking
    const cleanPhone = phone_number.replace(/\D/g, "");
    const emailLower = email.trim().toLowerCase();

    // Find staff for instructor (cls may already carry instructor_id for slot flow)
    let staff: any = null;
    if ((cls as any)?.instructor_id) {
      staff = { id: (cls as any).instructor_id, full_name: cls.instructor };
    } else {
      const { data } = await service.from("staff_members").select("id, full_name").ilike("full_name", cls.instructor).maybeSingle();
      staff = data;
    }

    // Branch attribution: the selected CLASS's branch is authoritative.
    // Slot flow (no class row): validated ?branch slug, else Main branch.
    // Pre-migration DBs (no locations table) resolve null and omit the column.
    let trialBranchId: string | null = (cls as any)?.location_id || null;
    if (!trialBranchId) {
      try {
        const slug = typeof body.branch === "string" ? body.branch.trim().toLowerCase() : "";
        if (slug) {
          const { data: loc } = await service.from("locations").select("id").eq("slug", slug).eq("status", "active").maybeSingle();
          if (loc) trialBranchId = loc.id;
        }
        if (!trialBranchId) {
          const { data: main } = await service.from("locations").select("id").eq("slug", "main-studio").maybeSingle();
          if (main) trialBranchId = main.id;
        }
      } catch {}
    }

    const trialInsert: Record<string, unknown> = {
      full_name: full_name.trim(),
      phone_number: cleanPhone,
      email: emailLower,
      trial_date: cls.class_date,
      trial_time: cls.class_time,
      class_id: cls.id || null,
      class_name: cls.title,
      instructor_id: staff?.id || null,
      instructor_name: cls.instructor,
      // Payment references live in razorpay_* columns — keep notes for real staff notes
      status: "Scheduled",
      source: "Website",
      interest: cls.title,
      pipeline_stage: "New",
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      razorpay_order_id: razorpay_order_id,
      razorpay_payment_id: razorpay_payment_id,
      razorpay_signature: razorpay_signature,
      payment_status: "paid",
      payment_amount: payment.amount,
      ...(trialBranchId ? { location_id: trialBranchId } : {}),
    };

    let trialRes = await service.from("trial_members").insert(trialInsert).select("*").single();
    if (trialRes.error) {
      // Fallback for old DB without new columns
      if (trialRes.error.code === "PGRST204") {
        const minimal: Record<string, unknown> = {
          full_name: trialInsert.full_name,
          phone_number: trialInsert.phone_number,
          email: trialInsert.email,
          trial_date: trialInsert.trial_date,
          trial_time: trialInsert.trial_time,
          class_id: trialInsert.class_id,
          class_name: trialInsert.class_name,
          instructor_id: trialInsert.instructor_id,
          instructor_name: trialInsert.instructor_name,
          status: trialInsert.status,
          created_at: trialInsert.created_at,
          updated_at: trialInsert.updated_at,
        };
        const retry = await service.from("trial_members").insert(minimal).select("*").single();
        if (retry.error) {
          console.error("Trial insert retry error:", retry.error);
          return NextResponse.json({ error: "Failed to book trial. Please try again." }, { status: 400 });
        }
        trialRes = retry;
      } else {
        console.error("Trial insert error:", trialRes.error);
        return NextResponse.json({ error: "Failed to book trial. Please try again." }, { status: 400 });
      }
    }

    // Also create a lead record for historical purposes (optional, but spec says leads should remain)
    try {
      await service.from("leads").insert({
        full_name: full_name.trim(),
        phone_number: cleanPhone,
        email: emailLower,
        source: "Website",
        interest: cls.title,
        pipeline_stage: "Trial Booked",
        primary_location: "CorhausPilates - Main Branch",
        notes: `Trial booked via Razorpay: ${razorpay_payment_id}`,
      });
    } catch {}

    // Create booking via the existing booking logic
    // Only possible when a real classes row exists and the user is an approved member
    const { data: approvedMember } = await service.from("approved_members").select("id").ilike("email", emailPattern(emailLower)).maybeSingle();
    if (approvedMember && cls.id) {
      // Check capacity again and create booking
      const { data: existingBooking } = await service.from("bookings").select("id").eq("class_id", cls.id).eq("member_id", approvedMember.id).maybeSingle();
      if (!existingBooking) {
        const { data: bookingData } = await service.from("bookings").insert({
          class_id: cls.id,
          member_id: approvedMember.id,
          booking_status: "booked",
          created_at: new Date().toISOString(),
        }).select("id").maybeSingle();

        if (bookingData?.id) {
          try {
            const { handleBookingConfirmed } = await import("@/lib/whatsapp/events");
            await handleBookingConfirmed(bookingData.id);
          } catch (e) {
            console.error("[trial:verify-payment] WhatsApp confirmation error:", e);
          }
        }
      }
    }

    // Create the exact invoice for this trial payment (find-or-create: immediate + idempotent)
    const invoiceId = await ensureTrialInvoice(service, {
      trialId: trialRes.data.id,
      fullName: full_name.trim(),
      email: emailLower,
      phone: cleanPhone,
      classTitle: cls.title,
      classDate: cls.class_date,
      amountRupees: payment.amount ? Number(payment.amount) / 100 : null,
      priceBranchId: trialBranchId,
      branchId: trialBranchId,
      paymentId: razorpay_payment_id,
      orderId: razorpay_order_id,
      platformFeePct,
      platformFeeAmount,
    });

    // Notify admins of new trial payment via Web Push
    try {
      const { sendPushToRole } = await import("@/lib/push/service");
      const amt = payment.amount ? Number(payment.amount) / 100 : 0;
      await sendPushToRole(
        "admin",
        {
          title: "💰 Trial Payment Received!",
          body: "₹" + amt + " received from " + full_name.trim() + " for " + (cls?.title || "Trial") + ".",
          url: "/admin/billing/invoices",
          tag: "payment-trial-" + trialRes.data.id,
        },
        "admin_payment_received"
      );
    } catch (pushErr) {
      console.error("[trial:verify-payment] push error:", pushErr);
    }

    return NextResponse.json({ success: true, trialId: trialRes.data.id, invoiceId, message: "Trial booked successfully" });
  } catch (err: any) {
    console.error("verify-payment error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
