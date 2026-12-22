import { NextResponse } from "next/server";
import { createClient as createServerClient } from "@/lib/supabase/server";
import { createClient } from "@supabase/supabase-js";

export async function POST(req: Request) {
  try {
    // 1. Authenticate user
    const supabaseServer = await createServerClient();
    const { data: { user } } = await supabaseServer.auth.getUser();
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { classId } = await req.json();

    if (!classId) {
      return NextResponse.json({ error: "Missing classId" }, { status: 400 });
    }

    // 2. Use service role for all DB operations (bypasses RLS)
    const supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    );

    // 3. Canonical member authorization check
    const { verifyCanonicalMemberAuthorization } = await import("@/lib/auth-canonical");
    const authResult = await verifyCanonicalMemberAuthorization(user);

    if (!authResult.authorized || !authResult.member) {
      return NextResponse.json({ error: authResult.error || "No approved active member profile found for your account. Please contact the studio." }, { status: 403 });
    }

    const amData = authResult.member;

    const todayStr = new Date().toISOString().split("T")[0];
    const { data: activeFreeze } = await supabase
      .from("membership_freezes")
      .select("id, freeze_end")
      .eq("member_id", amData.id)
      .eq("status", "active")
      .gte("freeze_end", todayStr)
      .maybeSingle();

    if (activeFreeze || amData.membership_status === "frozen" || amData.freeze_status === "frozen") {
      return NextResponse.json({ error: "Your membership is currently frozen. Please resume your membership before booking classes." }, { status: 403 });
    }

    // The bookings table's member_id FK references profiles(id) = auth.uid().
    // Use user.id for the bookings insert; use amData.id only for plan lookups.
    const memberId = user.id;         // auth UUID → satisfies bookings_member_id_fkey
    const approvedMemberId = amData.id; // approved_members UUID → used for plan queries

    // 4. Check class exists — select * to avoid issues with optional columns like is_active
    const { data: cls, error: clsError } = await supabase
      .from("classes")
      .select("*")
      .eq("id", classId)
      .maybeSingle();


    if (clsError) {
      console.error("Class fetch error:", clsError);
      return NextResponse.json({ error: "Class lookup failed. Please try again." }, { status: 500 });
    }
    if (!cls) {
      return NextResponse.json({ error: "Class not found." }, { status: 404 });
    }
    // Only block if explicitly set to false (null/undefined means active)
    if (cls.is_active === false) {
      return NextResponse.json({ error: "This class is currently inactive." }, { status: 400 });
    }

    // Branch isolation: members may only book classes in their own branch.
    // (Member identity — and therefore branch — always comes from the session.)
    const memberBranch = (amData as any).location_id || null;
    if (!memberBranch) {
      return NextResponse.json({ error: "Your account has no branch assigned. Please contact the studio." }, { status: 403 });
    }
    if ((cls as any).location_id && (cls as any).location_id !== memberBranch) {
      return NextResponse.json({ error: "This class belongs to another branch." }, { status: 403 });
    }

    // 5. Check not already booked (check both auth UUID and approved_member UUID for robustness)
    const { data: existingBooking, error: existingError } = await supabase
      .from("bookings")
      .select("id, booking_status")
      .eq("class_id", classId)
      .or(`member_id.eq.${memberId},member_id.eq.${approvedMemberId}`)
      .not("booking_status", "eq", "cancelled")
      .maybeSingle();

    if (existingError) {
      console.error("Existing booking check error:", existingError);
      return NextResponse.json({ error: "Booking check failed. Please try again." }, { status: 500 });
    }
    if (existingBooking) {
      return NextResponse.json({ error: "You are already booked for this class.", bookingId: existingBooking.id }, { status: 409 });
    }

    // 6. Find active purchased plan — uses approvedMemberId (approved_members.id)
    const { data: plan, error: planError } = await supabase
      .from("member_purchased_plans")
      .select("id, sessions_total, sessions_remaining, status, valid_until, plan_name, invoice_id")
      .eq("approved_member_id", approvedMemberId)
      .eq("status", "active")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (planError) {
      console.error("Plan lookup error:", planError);
      return NextResponse.json({ error: "Plan lookup failed. Please try again." }, { status: 500 });
    }

    if (!plan) {
      // Check if they have any plan at all (even inactive/expired)
      const { data: anyPlan } = await supabase
        .from("member_purchased_plans")
        .select("id, status, valid_until")
        .eq("approved_member_id", approvedMemberId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (anyPlan && anyPlan.valid_until && new Date(anyPlan.valid_until) < new Date()) {
        return NextResponse.json({ error: "Your plan has expired. Please renew to book classes." }, { status: 403 });
      }
      return NextResponse.json({ error: "No active plan found. Please contact the studio to activate your membership." }, { status: 403 });
    }

    // 7. Check session credits
    if (plan.sessions_total !== null) {
      if (!plan.sessions_remaining || plan.sessions_remaining <= 0) {
        return NextResponse.json({ error: "No remaining sessions on your plan." }, { status: 403 });
      }
    }

    // 9. Check capacity — waitlist if full
    const { count: currentCount, error: countError } = await supabase
      .from("bookings")
      .select("id", { count: "exact", head: true })
      .eq("class_id", classId)
      .in("booking_status", ["booked", "confirmed", "checked_in", "completed"]);

    if (countError) {
      console.error("Capacity check error:", countError);
    }

    const maxCapacity = cls.max_capacity ?? 10;
    const bookingStatus = (currentCount ?? 0) >= maxCapacity ? "waitlisted" : "booked";

    // 10. Insert booking (try with purchased_plan_id first, fallback without it if column is missing in DB schema)
    let newBooking: { id: string } | null = null;
    let insertError: any = null;

    const resWithPlan = await supabase
      .from("bookings")
      .insert({
        class_id: classId,
        member_id: memberId,
        booking_status: bookingStatus,
        purchased_plan_id: plan.id,
        location_id: memberBranch,
        created_at: new Date().toISOString(),
      })
      .select("id")
      .single();

    newBooking = resWithPlan.data;
    insertError = resWithPlan.error;

    if (insertError && (insertError.message?.includes("purchased_plan_id") || insertError.code === "PGRST204")) {
      console.warn("[BOOK API] purchased_plan_id column not found in bookings table, falling back to insert without it.");
      const resWithoutPlan = await supabase
        .from("bookings")
        .insert({
          class_id: classId,
          member_id: memberId,
          booking_status: bookingStatus,
          location_id: memberBranch,
          created_at: new Date().toISOString(),
        })
        .select("id")
        .single();

      newBooking = resWithoutPlan.data;
      insertError = resWithoutPlan.error;
    }

    if (insertError || !newBooking) {
      console.error("Booking insert error:", insertError);
      return NextResponse.json({ error: "Failed to create booking. Please try again." }, { status: 500 });
    }

    // 11. Deduct session credit for session-based plans
    if (bookingStatus !== "waitlisted" && plan.sessions_total !== null) {
      await supabase
        .from("member_purchased_plans")
        .update({ sessions_remaining: Math.max(0, (plan.sessions_remaining ?? 1) - 1) })
        .eq("id", plan.id);
    }

    // 12. Queue the WhatsApp confirmation as an asynchronous side effect.
    // The booking is already committed, so this can only ever add a message job.
    // tryEnqueueWhatsappMessage never throws and never blocks the response.
    if (bookingStatus === "booked") {
      try {
        const { handleBookingConfirmed } = await import("@/lib/whatsapp/events");
        await handleBookingConfirmed(newBooking.id);
      } catch (e) {
        console.error("[whatsapp] booking_confirmation enqueue failed (booking unaffected):", e);
      }
    }

    // 13. Send Web Push notification to the member about their booking and remaining sessions/days
    try {
      const { sendPushToUser } = await import("@/lib/push/service");
      const remaining = plan.sessions_total !== null ? Math.max(0, (plan.sessions_remaining ?? 1) - 1) : null;
      let sessionNote = "";
      if (remaining !== null && plan.sessions_total !== null) {
        sessionNote = " • " + remaining + " of " + plan.sessions_total + " sessions left";
      }
      let validityNote = "";
      if (plan.valid_until) {
        const diffDays = Math.max(0, Math.ceil((new Date(plan.valid_until).getTime() - Date.now()) / (1000 * 60 * 60 * 24)));
        validityNote = " • " + diffDays + " days valid";
      }

      const statusTitle = bookingStatus === "waitlisted" ? "Added to Waitlist ⏳" : "Class Booked! 🎉";
      const classTitle = cls.title || cls.name || "Class";
      const classTime = cls.start_time ? (" at " + cls.start_time) : "";
      const classDate = cls.date || cls.class_date || todayStr;
      const pushBody = classTitle + " on " + classDate + classTime + "." + sessionNote + validityNote;

      // Notify both user.id (auth UUID) and amData.id (approved member UUID)
      await Promise.allSettled([
        sendPushToUser(
          user.id,
          {
            title: statusTitle,
            body: pushBody,
            url: "/member/bookings",
            tag: "booking-" + newBooking.id,
          },
          "member_booking_confirmed"
        ),
        sendPushToUser(
          amData.id,
          {
            title: statusTitle,
            body: pushBody,
            url: "/member/bookings",
            tag: "booking-" + newBooking.id,
          },
          "member_booking_confirmed"
        ),
      ]);
    } catch (pushErr) {
      console.error("[book] push notification error:", pushErr);
    }

    return NextResponse.json({
      success: true,
      bookingId: newBooking.id,
      status: bookingStatus,
      planName: plan.plan_name,
      sessionsRemaining: plan.sessions_total !== null ? Math.max(0, (plan.sessions_remaining ?? 1) - 1) : null,
    });
  } catch (e) {
    console.error("Book class error:", e);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
