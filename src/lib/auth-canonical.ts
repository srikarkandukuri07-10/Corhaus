import type { User } from "@supabase/supabase-js";
import { getUserAccess } from "@/lib/auth/server";
import type { MemberMatch } from "@/lib/auth/rules";

export type MemberAuthorizationResult =
  | { authorized: true; member: MemberMatch; error?: undefined }
  | { authorized: false; member: null; error: string };

/** Confirms the signed-in user is a member with portal access. */
export async function verifyCanonicalMemberAuthorization(
  user: Pick<User, "id" | "email">
): Promise<MemberAuthorizationResult> {
  const access = await getUserAccess(user);
  if (access.kind === "member") return { authorized: true, member: access.member };
  return {
    authorized: false,
    member: null,
    error: "Your account doesn't have member access. Please contact the studio.",
  };
}
