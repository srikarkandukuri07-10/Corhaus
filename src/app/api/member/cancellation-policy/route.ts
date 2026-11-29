import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getUserAccess } from "@/lib/auth/server";
import { getCancellationPolicy } from "@/lib/cancellationPolicy";

/** Read-only copy for members, who can't use /api/admin. */
export async function GET() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if ((await getUserAccess(user)).kind !== "member") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  return NextResponse.json({ policy: await getCancellationPolicy() });
}
