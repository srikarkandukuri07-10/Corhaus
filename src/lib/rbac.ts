import { NextResponse } from "next/server";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { createClient as createServerClient } from "@/lib/supabase/server";
import { getServiceClient, getUserAccess } from "@/lib/auth/server";
import type { Access } from "@/lib/auth/rules";

export interface UserRolePermissions {
  role: string;
  roleId: string;
  permissions: string[]; // action keys such as "members.view", or ["*"] for Owners
}

/**
 * Owners can do everything. Everyone else, Managers included, has exactly what
 * their role was given. has_database_permission() enforces the same rule.
 */
export async function permissionsForAccess(
  access: Access,
  service: SupabaseClient
): Promise<UserRolePermissions> {
  if (access.kind === "none") return { role: "Guest", roleId: "guest-default", permissions: [] };
  if (access.kind !== "staff") return { role: "Member", roleId: "member-default", permissions: [] };
  if (access.role === "Owner") return { role: "Owner", roleId: "owner-default", permissions: ["*"] };

  const { data: roles, error } = await service.from("roles").select("id, name");
  if (error) throw new Error(`Could not load roles: ${error.message}`);
  const role = (roles ?? []).find((r) => r.name.toLowerCase() === access.role.toLowerCase());
  // Active staff may still sign in when their role was removed, with no permissions.
  if (!role) return { role: access.role, roleId: "unknown-role", permissions: [] };

  const { data, error: permError } = await service
    .from("role_permissions")
    .select("permissions(action_key)")
    .eq("role_id", role.id);
  if (permError) throw new Error(`Could not load permissions: ${permError.message}`);
  const rows = (data ?? []) as unknown as { permissions: { action_key: string } | null }[];
  return {
    role: role.name,
    roleId: role.id,
    permissions: rows.flatMap((r) => (r.permissions ? [r.permissions.action_key] : [])),
  };
}

async function getSignedInUser(): Promise<User | null> {
  const supabase = await createServerClient();
  const { data } = await supabase.auth.getUser();
  return data.user;
}

// 60s in-memory memo per warm lambda instance: every API route re-resolves
// role+permissions (2-4 DB roundtrips) per request; on a warm instance that
// dominated route latency. Role edits propagate within a minute at most
// (the roles page also forces a client refresh). Failures are never cached.
const permMemo = new Map<string, { data: UserRolePermissions; at: number }>();
const PERM_MEMO_TTL_MS = 60_000;

/** Fails closed: any error means no access. */
export async function getUserRolePermissions(
  knownUser?: Pick<User, "id" | "email"> | null
): Promise<UserRolePermissions> {
  try {
    const service = getServiceClient();
    const user = knownUser ?? (await getSignedInUser());
    if (user) {
      const hit = permMemo.get(user.id);
      if (hit && Date.now() - hit.at < PERM_MEMO_TTL_MS) return hit.data;
    }
    const result = await permissionsForAccess(await getUserAccess(user, service), service);
    if (user) {
      if (permMemo.size > 500) permMemo.clear();
      permMemo.set(user.id, { data: result, at: Date.now() });
    }
    return result;
  } catch (err) {
    console.error("getUserRolePermissions error:", err);
    return { role: "Guest", roleId: "guest-default", permissions: [] };
  }
}

export function hasPermission(permissions: string[], actionKey: string): boolean {
  return permissions.includes("*") || permissions.includes(actionKey);
}

export type StaffCheck =
  | { ok: true; user: User; role: string; permissions: string[]; service: SupabaseClient }
  | { ok: false; response: NextResponse };

/**
 * Requires active staff with at least one of the given permissions, or any
 * active staff when none are given.
 */
export async function requireStaff(...anyOf: string[]): Promise<StaffCheck> {
  const user = await getSignedInUser();
  if (!user) return { ok: false, response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  const { role, permissions } = await getUserRolePermissions(user);
  const isStaff = role !== "Guest" && role !== "Member";
  if (!isStaff || (anyOf.length > 0 && !anyOf.some((p) => hasPermission(permissions, p)))) {
    return {
      ok: false,
      response: NextResponse.json({ error: "You don't have permission to do this." }, { status: 403 }),
    };
  }
  return { ok: true, user, role, permissions, service: getServiceClient() };
}

/** Studio settings: Owners and Managers only, matching the Settings menu. */
export async function requireOwnerOrManager(): Promise<StaffCheck> {
  const check = await requireStaff();
  if (check.ok && check.role !== "Owner" && check.role !== "Manager") {
    return {
      ok: false,
      response: NextResponse.json({ error: "Only Owners and Managers can do this." }, { status: 403 }),
    };
  }
  return check;
}

export async function verifyApiPermission(
  actionKey: string
): Promise<{ authorized: true; response?: undefined } | { authorized: false; response: NextResponse }> {
  const check = await requireStaff(actionKey);
  return check.ok ? { authorized: true } : { authorized: false, response: check.response };
}
