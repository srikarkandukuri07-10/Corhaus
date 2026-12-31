"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { usePathname } from "next/navigation";

// Global event name used to force a permission refresh across the app.
export const PERMISSIONS_REFRESH_EVENT = "corhaus:permissions-refresh";

// BroadcastChannel name so changes propagate across open tabs.
const PERMISSIONS_CHANNEL = "corhaus-permissions";

/**
 * Requests a re-fetch of the current user's role + permissions.
 * Dispatches a window event so every mounted hook refetches,
 * and broadcasts via BroadcastChannel so other tabs also refresh.
 */
export function refreshPermissions() {
  try {
    window.dispatchEvent(new Event(PERMISSIONS_REFRESH_EVENT));
  } catch (_) {}
  if (typeof BroadcastChannel !== "undefined") {
    try {
      const channel = new BroadcastChannel(PERMISSIONS_CHANNEL);
      channel.postMessage("refresh");
      channel.close();
    } catch (_) {}
  }
}

// Module-level cache: permissions change rarely, but the hook remounts and
// pathname-changes on every navigation — refetching each time added a full
// auth+roles roundtrip to every page load. Fresh for 60s; refresh events
// (role edits) invalidate immediately via invalidatePermissionsCache().
interface PermCache {
  role: string;
  roleId: string;
  permissions: string[];
  at: number;
}
let permCache: PermCache | null = null;
let permInflight: Promise<PermCache | null> | null = null;
const PERM_TTL_MS = 60_000;

export function invalidatePermissionsCache() {
  permCache = null;
}

export async function loadPermissions(force = false): Promise<PermCache | null> {
  if (!force && permCache && Date.now() - permCache.at < PERM_TTL_MS) return permCache;
  if (permInflight && !force) return permInflight;
  permInflight = (async () => {
    try {
      const res = await fetch("/api/admin/my-permissions", { cache: "no-store" });
      if (!res.ok) return null;
      const data = await res.json();
      permCache = {
        role: data.role || "",
        roleId: data.roleId || "",
        permissions: data.permissions || [],
        at: Date.now(),
      };
      return permCache;
    } catch (err) {
      console.error("Failed to load permissions:", err);
      return null;
    } finally {
      permInflight = null;
    }
  })();
  return permInflight;
}

export function usePermissions() {
  const [role, setRole] = useState<string>("");
  const [roleId, setRoleId] = useState<string>("");
  const [permissions, setPermissions] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const pathname = usePathname();
  const lastFetchedKey = useRef<string>("");

  const fetchPerms = useCallback(async (force = false) => {
    try {
      const cached = await loadPermissions(force);
      if (cached) {
        const key = `${cached.role}|${[...cached.permissions].sort().join(",")}`;
        // Only trigger a re-render if the payload actually changed.
        if (key !== lastFetchedKey.current) {
          lastFetchedKey.current = key;
          setRole(cached.role);
          setRoleId(cached.roleId);
          setPermissions(cached.permissions);
        }
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchPerms();
  }, [pathname, fetchPerms]);

  // Re-fetch whenever a refresh is requested (after role permission edits).
  useEffect(() => {
    const onRefresh = () => {
      invalidatePermissionsCache();
      void fetchPerms(true);
    };
    window.addEventListener(PERMISSIONS_REFRESH_EVENT, onRefresh);
    let channel: BroadcastChannel | undefined;
    if (typeof BroadcastChannel !== "undefined") {
      try {
        channel = new BroadcastChannel(PERMISSIONS_CHANNEL);
        channel.onmessage = onRefresh;
      } catch (_) {}
    }
    return () => {
      window.removeEventListener(PERMISSIONS_REFRESH_EVENT, onRefresh);
      try {
        channel?.close();
      } catch (_) {}
    };
  }, [fetchPerms]);

  const hasPerm = useCallback(
    (actionKey: string) => {
      if (role === "Owner") return true;
      if (permissions.includes("*")) return true;
      return permissions.includes(actionKey);
    },
    [role, permissions]
  );

  return { role, roleId, permissions, loading, hasPerm, refresh: fetchPerms };
}
