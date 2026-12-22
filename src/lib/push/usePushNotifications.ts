"use client";

import { useState, useEffect, useCallback } from "react";

function urlBase64ToUint8Array(base64String: string) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function usePushNotifications() {
  const [isSupported, setIsSupported] = useState(false);
  const [permission, setPermission] = useState<NotificationPermission>("default");
  const [isSubscribed, setIsSubscribed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [vapidPublicKey, setVapidPublicKey] = useState<string>(
    process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim() || ""
  );
  const [serverConfigured, setServerConfigured] = useState(true);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;

    async function init() {
      if (
        typeof window === "undefined" ||
        !("serviceWorker" in navigator) ||
        !("PushManager" in window)
      ) {
        setReady(true);
        return;
      }

      setPermission(Notification.permission);

      let resolvedKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim() || "";
      try {
        const res = await fetch("/api/push/subscribe", { cache: "no-store" });
        if (res.ok) {
          const data = await res.json();
          if (data.publicKey && !resolvedKey) {
            resolvedKey = String(data.publicKey).trim();
          }
          if (typeof data.serverConfigured === "boolean") {
            setServerConfigured(data.serverConfigured);
          }
        }
      } catch {
        // Fallback to build-time env var if available
      }

      if (cancelled) return;

      if (resolvedKey) {
        setVapidPublicKey(resolvedKey);
        setIsSupported(true);
      } else {
        setIsSupported(false);
      }

      try {
        const registration = await navigator.serviceWorker.ready;
        const subscription = await registration.pushManager.getSubscription();
        if (!cancelled) {
          setIsSubscribed(Boolean(subscription));
          if (subscription && resolvedKey) {
            fetch("/api/push/subscribe", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ subscription: subscription.toJSON() }),
            }).catch(() => {});
          }
        }
      } catch {
        // Ignore service worker check failure
      } finally {
        if (!cancelled) setReady(true);
      }
    }

    init();
    return () => {
      cancelled = true;
    };
  }, []);

  const subscribe = useCallback(async () => {
    if (!isSupported || !vapidPublicKey) return false;
    setLoading(true);

    try {
      const perm = await Notification.requestPermission();
      setPermission(perm);
      if (perm !== "granted") {
        setLoading(false);
        return false;
      }

      const registration = await navigator.serviceWorker.ready;
      let sub = await registration.pushManager.getSubscription();
      if (!sub) {
        sub = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
        });
      }

      const res = await fetch("/api/push/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subscription: sub.toJSON(),
        }),
      });

      if (res.ok) {
        setIsSubscribed(true);
        // Fire a test notification via server push (falls back to local SW notification if server VAPID is missing)
        let serverPushed = false;
        try {
          const testRes = await fetch("/api/push/test", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              title: "🎉 Notifications Enabled!",
              body: "You will now receive real-time alerts from Corhaus Pilates.",
            }),
          });
          if (testRes.ok) {
            const testData = await testRes.json();
            serverPushed = (testData.sentCount || 0) > 0;
          }
        } catch {}

        if (!serverPushed) {
          try {
            await registration.showNotification("🎉 Notifications Enabled!", {
              body: "You will now receive lock-screen alerts from Corhaus Pilates.",
              icon: "/corhaus-logo.png",
              badge: "/corhaus-badge.png",
              data: { url: "/" },
            });
          } catch {}
        }

        setLoading(false);
        return true;
      }
    } catch (err) {
      console.error("[PUSH] Subscription error:", err);
    } finally {
      setLoading(false);
    }
    return false;
  }, [isSupported, vapidPublicKey]);

  const sendTestNotification = useCallback(async () => {
    try {
      const res = await fetch("/api/push/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "🔔 Corhaus Test Notification",
          body: "Your app notifications are active and working on this device.",
        }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.sentCount > 0) {
        return { ok: true, mode: "server" as const };
      }

      if (typeof window !== "undefined" && "serviceWorker" in navigator) {
        const registration = await navigator.serviceWorker.ready;
        await registration.showNotification("🔔 Corhaus Test Notification (Local Preview)", {
          body: data?.error || "Browser notification works. Check server VAPID keys for background push.",
          icon: "/corhaus-logo.png",
          badge: "/corhaus-badge.png",
          data: { url: "/" },
        });
        return { ok: false, error: data?.error || "Server push keys missing", mode: "local" as const };
      }

      return { ok: false, error: data?.error || "Failed to send test notification" };
    } catch (err: any) {
      return { ok: false, error: err.message || "Network error" };
    }
  }, []);

  const unsubscribe = useCallback(async () => {
    if (!isSupported) return false;
    setLoading(true);
    try {
      const registration = await navigator.serviceWorker.ready;
      const sub = await registration.pushManager.getSubscription();
      if (sub) {
        await fetch("/api/push/subscribe", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ endpoint: sub.endpoint }),
        });
        await sub.unsubscribe();
      }
      setIsSubscribed(false);
    } catch (err) {
      console.error("[PUSH] Unsubscribe error:", err);
    } finally {
      setLoading(false);
    }
    return true;
  }, [isSupported]);

  return {
    ready,
    isSupported,
    serverConfigured,
    permission,
    isSubscribed,
    loading,
    subscribe,
    unsubscribe,
    sendTestNotification,
  };
}
