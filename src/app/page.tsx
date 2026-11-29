import { redirect } from "next/navigation";
import { PORTAL_PATH } from "@/lib/auth/rules";
import { getUserAccess } from "@/lib/auth/server";
import { createClient } from "@/lib/supabase/server";

export default async function Home() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();

  if (!user) {
    // Public visitors (including leads who strip /trial) see the trial page, not the login
    redirect("/trial");
  }

  // Authenticated users go to their dashboard
  const access = await getUserAccess(user);
  redirect(access.kind === "none" ? "/auth/login" : PORTAL_PATH[access.kind]);
}
