import Link from "next/link";
import { useEffect, useState } from "react";

interface LogoProps {
  href?: string;
  variant?: "white" | "dark" | "auto" | "gold";
  size?: "sm" | "md" | "lg" | "banner";
  className?: string;
  /** Override logo url (e.g. from business profile). If omitted, auto-fetches from API. */
  logoUrl?: string | null;
}

// Shared logo fetch: every Logo mount used to fire its own
// /api/admin/settings/business-profile request. One shared promise + 5-min TTL.
let logoCache: { url: string | null; at: number } | null = null;
let logoInflight: Promise<string | null> | null = null;

function loadBusinessLogo(): Promise<string | null> {
  if (logoCache && Date.now() - logoCache.at < 5 * 60_000) return Promise.resolve(logoCache.url);
  if (logoInflight) return logoInflight;
  logoInflight = fetch("/api/admin/settings/business-profile", { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => {
      logoCache = { url: j?.profile?.logo_url || null, at: Date.now() };
      return logoCache.url;
    })
    .catch(() => null)
    .finally(() => {
      logoInflight = null;
    });
  return logoInflight;
}

export default function Logo({
  href,
  variant = "white",
  size = "md",
  className = "",
  logoUrl: logoUrlProp,
}: LogoProps) {
  const [fetchedLogoUrl, setFetchedLogoUrl] = useState<string | null>(null);

  // Auto-fetch business profile logo if not explicitly provided
  useEffect(() => {
    if (logoUrlProp !== undefined) return;
    let cancelled = false;
    loadBusinessLogo().then((url) => {
      if (!cancelled && url) setFetchedLogoUrl(url);
    });
    return () => {
      cancelled = true;
    };
  }, [logoUrlProp]);

  const logoUrl = logoUrlProp !== undefined ? logoUrlProp : fetchedLogoUrl;

  // Strict 1:1 square dimensions — never a rectangle, preserves exact image dimensions
  const squareDim = size === "banner" ? 72 : size === "lg" ? 56 : size === "sm" ? 36 : 44;

  const isWhiteVariant = variant === "white";

  // When a custom uploaded logo exists or when in admin rail (variant="white" or size="banner"),
  // display the exact square logo image with 1:1 aspect ratio.
  if (logoUrl || isWhiteVariant || size === "banner") {
    const srcToUse = logoUrl || "/corhaus-logo.png";
    const imageSquare = (
      <span
        className={`inline-flex items-center justify-center overflow-hidden shrink-0 aspect-square shadow-xs ${className}`}
        style={{
          width: squareDim,
          height: squareDim,
          borderRadius: "14px",
        }}
      >
        <img
          src={srcToUse}
          alt="Corhaus - Pilates for everyone"
          className="w-full h-full object-cover"
          style={{ width: "100%", height: "100%", aspectRatio: "1 / 1" }}
        />
      </span>
    );

    if (href) {
      return (
        <Link href={href} className="inline-flex items-center justify-center hover:opacity-90 transition-opacity">
          {imageSquare}
        </Link>
      );
    }
    return imageSquare;
  }

  // Non-white variants without custom logo: original text logo for light pages
  const titleSizeClass = size === "lg" ? "text-3xl" : size === "sm" ? "text-xl" : "text-2xl";
  const taglineSizeClass = size === "lg" ? "text-[11px]" : size === "sm" ? "text-[9px]" : "text-[10px]";
  const mainTextColor = variant === "gold" ? "text-amber-400" : variant === "dark" ? "text-fg" : "text-fg dark:text-white";
  const tagtextColor = variant === "gold" ? "text-amber-300/90" : variant === "dark" ? "text-fg-3" : "text-fg-3 dark:text-white/85";

  const textContent = (
    <div className={`inline-flex flex-col text-left leading-none select-none ${className}`}>
      <div className={`flex items-baseline ${mainTextColor}`}>
        <span className={`${titleSizeClass} font-normal tracking-tight`} style={{ fontFamily: "var(--font-cormorant), 'Cormorant Garamond', Georgia, serif" }}>
          Cor
        </span>
        <span className={`${titleSizeClass} font-extralight tracking-tight`} style={{ fontFamily: "var(--font-cormorant), 'Cormorant Garamond', Georgia, serif", fontWeight: 300 }}>
          haus
        </span>
      </div>
      <p className={`${taglineSizeClass} tracking-[0.14em] font-serif lowercase mt-0.5 ${tagtextColor}`} style={{ fontFamily: "var(--font-cormorant), 'Cormorant Garamond', Georgia, serif" }}>
        Pilates for everyone
      </p>
    </div>
  );

  if (href) {
    return (
      <Link href={href} className="inline-block hover:opacity-90 transition-opacity">
        {textContent}
      </Link>
    );
  }
  return textContent;
}
