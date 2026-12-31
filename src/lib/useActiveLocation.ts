"use client";

import { useCallback, useEffect, useState } from "react";

export interface BranchLocation {
  id: string;
  name: string;
  slug: string;
  status?: string;
}

/**
 * Active branch for the signed-in user + branches they may switch to.
 * The server derives everything (never trusts client state); switching
 * reloads the page so no stale branch data can linger in any cache.
 */
// Module cache: layout + every page hook mount used to fire its own
// /api/location/active request on each navigation. One shared fetch per
// 5 minutes (branch switches reload the page, which resets everything).
interface LocCache {
  activeLocationId: string | null;
  locations: BranchLocation[];
  at: number;
}
let locCache: LocCache | null = null;
let locInflight: Promise<LocCache | null> | null = null;
const LOC_STORAGE_KEY = "corhaus:active-location";

// Seed from sessionStorage so the branch id is correct on first render —
// without this, pages fetch once with location=null, then refetch when it
// resolves (visible as duplicate API calls + double load time).
try {
  const raw = sessionStorage.getItem(LOC_STORAGE_KEY);
  if (raw) {
    const parsed = JSON.parse(raw) as LocCache;
    if (parsed && typeof parsed.at === "number" && Date.now() - parsed.at < 5 * 60_000) {
      locCache = parsed;
    }
  }
} catch {}

async function loadActiveLocation(force = false): Promise<LocCache | null> {
  if (!force && locCache && Date.now() - locCache.at < 5 * 60_000) return locCache;
  if (locInflight && !force) return locInflight;
  locInflight = (async () => {
    try {
      const res = await fetch("/api/location/active", { cache: "no-store" });
      const json = await res.json().catch(() => null);
      if (res.ok && json) {
        locCache = {
          activeLocationId: json.activeLocationId || null,
          locations: Array.isArray(json.locations) ? json.locations : [],
          at: Date.now(),
        };
        try {
          sessionStorage.setItem(LOC_STORAGE_KEY, JSON.stringify(locCache));
        } catch {}
        return locCache;
      }
      return null;
    } catch {
      return null;
    } finally {
      locInflight = null;
    }
  })();
  return locInflight;
}

export function useActiveLocation() {
  const [activeLocationId, setActiveLocationId] = useState<string | null>(() => locCache?.activeLocationId ?? null);
  const [locations, setLocations] = useState<BranchLocation[]>(() => locCache?.locations ?? []);
  const [loading, setLoading] = useState(() => !(locCache && Date.now() - locCache.at < 5 * 60_000));

  const refresh = useCallback(async (force = false) => {
    const data = await loadActiveLocation(force);
    if (data) {
      setActiveLocationId(data.activeLocationId);
      setLocations(data.locations);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const switchLocation = useCallback(async (id: string) => {
    locCache = null;
    try {
      sessionStorage.removeItem(LOC_STORAGE_KEY);
    } catch {}
    const res = await fetch("/api/location/active", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ locationId: id }),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.success) {
      throw new Error(json?.error || "You do not have access to this location.");
    }
    window.location.reload();
  }, []);

  return { activeLocationId, locations, loading, refresh, switchLocation };
}
