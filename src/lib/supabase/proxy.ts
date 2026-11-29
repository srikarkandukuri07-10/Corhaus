import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { PORTAL_PATH } from "@/lib/auth/rules";
import { isApi, isUnder, kindMayUse, mayOpenAdminPage, needsLogin } from "@/lib/auth/routes";
import { getServiceClient, getUserAccess } from "@/lib/auth/server";
import { hasPermission, permissionsForAccess } from "@/lib/rbac";
import "@/lib/env";

/**
 * First gate for pages and APIs. Each API also checks its own permissions, so
 * this is never the only protection.
 */
export async function updateSession(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const protectedPath = needsLogin(pathname);
  const loginPage = isUnder(pathname, "/auth/login") || isUnder(pathname, "/auth/signup");

  // Public pages and APIs never depend on who is signed in.
  if (!protectedPath && !loginPage && pathname !== "/") {
    return NextResponse.next({ request });
  }

  let response = NextResponse.next({ request });
  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll(list) {
          list.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({ request });
          list.forEach(({ name, value, options }) => {
            const removing = !value || options?.maxAge === 0;
            // Cookies stay readable by the browser: the dashboards query
            // Supabase directly and need the session.
            response.cookies.set(name, value, {
              ...options,
              ...(removing ? {} : { maxAge: 604800 }),
              secure: true,
              sameSite: "lax",
            });
          });
        },
      },
    }
  );

  const keepCookies = <T extends NextResponse>(next: T): T => {
    response.cookies.getAll().forEach((cookie) => next.cookies.set(cookie));
    return next;
  };
  const redirect = (path: string, error?: string) => {
    const url = request.nextUrl.clone();
    url.pathname = path;
    url.search = error ? `?error=${error}` : "";
    return keepCookies(NextResponse.redirect(url));
  };
  const refuseApi = (status: 401 | 403 | 503, error: string) =>
    keepCookies(NextResponse.json({ error }, { status }));

  try {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      if (!protectedPath) return response;
      return isApi(pathname) ? refuseApi(401, "Please sign in.") : redirect("/auth/login");
    }

    const service = getServiceClient();
    const access = await getUserAccess(user, service);

    if (access.kind === "none") {
      if (!protectedPath) return response;
      if (isApi(pathname)) return refuseApi(403, "Your account doesn't have access.");
      // Clear the session, or the browser would be sent back here in a loop.
      await supabase.auth.signOut({ scope: "local" });
      return redirect("/auth/login", access.reason);
    }

    const portal = PORTAL_PATH[access.kind];
    if (loginPage || pathname === "/") return redirect(portal);

    if (!kindMayUse(pathname, access.kind)) {
      return isApi(pathname) ? refuseApi(403, "You don't have permission to do this.") : redirect(portal);
    }

    if (isUnder(pathname, "/admin")) {
      const { role, permissions } = await permissionsForAccess(access, service);
      if (!mayOpenAdminPage(pathname, role, (key) => hasPermission(permissions, key))) {
        return redirect("/admin/access-denied");
      }
    }

    return response;
  } catch (err) {
    // Never let someone through because a check failed.
    console.error("[proxy] access check failed:", err);
    if (!protectedPath) return response;
    return isApi(pathname)
      ? refuseApi(503, "We couldn't check your access. Please try again.")
      : new NextResponse("We couldn't check your access. Please refresh the page.", { status: 503 });
  }
}
