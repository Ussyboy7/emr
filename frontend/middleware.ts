import { NextRequest, NextResponse } from "next/server";
import {
  ACCESS_TOKEN_COOKIE,
  ACCESS_TOKEN_EXP_COOKIE,
  AUTH_ALLOWED_PAGES_COOKIE,
  AUTH_DENIED_PAGES_COOKIE,
  AUTH_HOME_ROUTE_COOKIE,
  AUTH_IS_SUPERUSER_COOKIE,
  AUTH_NEXT_REDIRECT_COOKIE,
  AUTH_SESSION_COOKIE,
  REFRESH_TOKEN_COOKIE,
  REFRESH_TOKEN_EXP_COOKIE,
  LEGACY_ACCESS_TOKEN_COOKIE,
  LEGACY_ACCESS_TOKEN_EXP_COOKIE,
  LEGACY_AUTH_ALLOWED_PAGES_COOKIE,
  LEGACY_AUTH_DENIED_PAGES_COOKIE,
  LEGACY_AUTH_HOME_ROUTE_COOKIE,
  LEGACY_AUTH_IS_SUPERUSER_COOKIE,
  LEGACY_AUTH_NEXT_REDIRECT_COOKIE,
  LEGACY_AUTH_SESSION_COOKIE,
  LEGACY_REFRESH_TOKEN_COOKIE,
  LEGACY_REFRESH_TOKEN_EXP_COOKIE,
} from "./lib/auth-cookie-names";
import { getHomeRouteFromAllowedPages, isPathAllowedByPages } from "./lib/home-route";

const API_PROXY_TARGET = (
  process.env.API_PROXY_TARGET ||
  (process.env.NODE_ENV === "development" ? "http://emr-backend-local:8001" : "http://backend:8000")
).replace(/\/$/, "");

type LiveAuthz =
  | {
      status: "ok";
      allowedPages: string[];
      deniedPages: string[];
      isSuperuser: boolean;
      home: string;
    }
  | { status: "unauthorized" }
  | { status: "unavailable" };

type MeResponse = {
  is_superuser?: boolean;
  permissions?: {
    pages?: unknown;
    denied_pages?: unknown;
  };
};

async function fetchLiveAuthz(accessToken: string): Promise<LiveAuthz> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3000);
  try {
    const response = await fetch(`${API_PROXY_TARGET}/api/v1/accounts/auth/me/`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json",
      },
      cache: "no-store",
      signal: controller.signal,
    });
    if (response.status === 401) return { status: "unauthorized" };
    if (!response.ok) return { status: "unavailable" };

    const data = (await response.json()) as MeResponse;
    const allowedPages = Array.isArray(data?.permissions?.pages)
      ? data.permissions.pages.filter((p): p is string => typeof p === "string")
      : [];
    const deniedPages = Array.isArray(data?.permissions?.denied_pages)
      ? data.permissions.denied_pages.filter((p): p is string => typeof p === "string")
      : [];
    const isSuperuser = data?.is_superuser === true;
    const home = isSuperuser ? "/dashboard" : (getHomeRouteFromAllowedPages(allowedPages) || "/no-access");

    return { status: "ok", allowedPages, deniedPages, isSuperuser, home };
  } catch {
    return { status: "unavailable" };
  } finally {
    clearTimeout(timeout);
  }
}

function authzCookieMaxAge(request: NextRequest): number {
  const raw =
    request.cookies.get(REFRESH_TOKEN_EXP_COOKIE)?.value ??
    request.cookies.get(LEGACY_REFRESH_TOKEN_EXP_COOKIE)?.value;
  const expiresAt = raw ? Number(raw) : NaN;
  if (Number.isFinite(expiresAt)) {
    return Math.max(60, Math.floor((expiresAt - Date.now()) / 1000));
  }
  return 12 * 60 * 60;
}

function writeFreshAuthzCookies(request: NextRequest, response: NextResponse, live: LiveAuthz & { status: "ok" }) {
  const maxAge = authzCookieMaxAge(request);
  const cookieOptions = { path: "/", sameSite: "lax" as const, maxAge };

  response.cookies.set(AUTH_SESSION_COOKIE, "1", cookieOptions);
  response.cookies.set(AUTH_ALLOWED_PAGES_COOKIE, JSON.stringify(live.allowedPages), cookieOptions);
  response.cookies.set(AUTH_DENIED_PAGES_COOKIE, JSON.stringify(live.deniedPages), cookieOptions);
  response.cookies.set(AUTH_IS_SUPERUSER_COOKIE, live.isSuperuser ? "1" : "0", cookieOptions);
  response.cookies.set(AUTH_HOME_ROUTE_COOKIE, live.home, cookieOptions);

  response.cookies.set(LEGACY_AUTH_SESSION_COOKIE, "", { path: "/", maxAge: 0 });
  response.cookies.set(LEGACY_AUTH_ALLOWED_PAGES_COOKIE, "", { path: "/", maxAge: 0 });
  response.cookies.set(LEGACY_AUTH_DENIED_PAGES_COOKIE, "", { path: "/", maxAge: 0 });
  response.cookies.set(LEGACY_AUTH_IS_SUPERUSER_COOKIE, "", { path: "/", maxAge: 0 });
  response.cookies.set(LEGACY_AUTH_HOME_ROUTE_COOKIE, "", { path: "/", maxAge: 0 });
}

/**
 * The page cookie is only a mirror of backend permissions. When it denies a
 * route (for example after a role update or a restored old tab), check the
 * live account before redirecting. A stale cookie must not lock a permitted
 * user out of the route.
 */
async function resolveStaleAuthz(
  request: NextRequest,
  pathname: string,
  accessToken: string | undefined,
  refreshToken: string | undefined,
): Promise<NextResponse | null> {
  if (accessToken) {
    const live = await fetchLiveAuthz(accessToken);
    if (live.status === "ok") {
      if (live.isSuperuser || isPathAllowedByPages(pathname, live.allowedPages, live.deniedPages)) {
        const response = NextResponse.next();
        writeFreshAuthzCookies(request, response, live);
        return response;
      }

      const url = request.nextUrl.clone();
      url.pathname = live.home || "/no-access";
      url.search = "";
      const response = NextResponse.redirect(url);
      writeFreshAuthzCookies(request, response, live);
      return response;
    }

    if (live.status === "unauthorized" && refreshToken) {
      // Access token expired or stale, but the refresh token is still present.
      // Let the client refresh it and sync fresh page cookies from /me.
      return NextResponse.next();
    }
    return null;
  }

  if (refreshToken) {
    // No access token cookie, but the client can restore it from the refresh token.
    return NextResponse.next();
  }

  return null;
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Public routes (explicitly unprotected).
  if (pathname === "/" || pathname === "/login") {
    return NextResponse.next();
  }

  const accessToken =
    request.cookies.get(ACCESS_TOKEN_COOKIE)?.value ??
    request.cookies.get(LEGACY_ACCESS_TOKEN_COOKIE)?.value;
  const refreshToken =
    request.cookies.get(REFRESH_TOKEN_COOKIE)?.value ??
    request.cookies.get(LEGACY_REFRESH_TOKEN_COOKIE)?.value;
  const accessExpRaw =
    request.cookies.get(ACCESS_TOKEN_EXP_COOKIE)?.value ??
    request.cookies.get(LEGACY_ACCESS_TOKEN_EXP_COOKIE)?.value;
  const accessExp = accessExpRaw ? Number(accessExpRaw) : null;
  const hasUnexpiredAccessToken =
    Boolean(accessToken) &&
    typeof accessExp === "number" &&
    Number.isFinite(accessExp) &&
    Date.now() <= accessExp;

  // Authentication presence check:
  // Prefer the explicit auth-session marker, but also accept unexpired access
  // token cookies so older sessions don't redirect-loop when emr_auth is missing.
  // Do not trust refresh-token-only sessions here: middleware cannot verify or
  // rotate them, and stale refresh cookies can otherwise create ghost sessions.
  const hasAuth =
    request.cookies.get(AUTH_SESSION_COOKIE)?.value === "1" ||
    request.cookies.get(LEGACY_AUTH_SESSION_COOKIE)?.value === "1" ||
    hasUnexpiredAccessToken;

  if (!hasAuth) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.searchParams.set("next", pathname);

    const response = NextResponse.redirect(url);
    // Make the desired redirect available to the client (fallback for non-JS users via ?next=).
    response.cookies.set(AUTH_NEXT_REDIRECT_COOKIE, pathname, {
      path: "/",
      maxAge: 60 * 5,
      sameSite: "lax",
    });
    // Clear any legacy redirect cookie to avoid stale paths.
    response.cookies.set(LEGACY_AUTH_NEXT_REDIRECT_COOKIE, "", {
      path: "/",
      maxAge: 0,
      sameSite: "lax",
    });
    return response;
  }

  const isSuperuser =
    request.cookies.get(AUTH_IS_SUPERUSER_COOKIE)?.value === "1" ||
    request.cookies.get(LEGACY_AUTH_IS_SUPERUSER_COOKIE)?.value === "1";
  if (isSuperuser) {
    return NextResponse.next();
  }

  // Avoid redirect loops.
  if (pathname === "/no-access" || pathname.startsWith("/no-access/")) {
    return NextResponse.next();
  }

  const pagesRaw =
    request.cookies.get(AUTH_ALLOWED_PAGES_COOKIE)?.value ??
    request.cookies.get(LEGACY_AUTH_ALLOWED_PAGES_COOKIE)?.value;
  if (!pagesRaw) {
    // Authenticated session but no authorization context — treat as a broken
    // session (cookie expired/cleared/tampered). Send the user back to /login
    // to force a fresh handshake; clear the session-presence cookies so the
    // top of this function won't redirect them straight back into the app.
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.searchParams.set("next", pathname);
    url.searchParams.set("reason", "missing_permissions");

    const response = NextResponse.redirect(url);
    response.cookies.set(AUTH_SESSION_COOKIE, "", { path: "/", maxAge: 0 });
    response.cookies.set(LEGACY_AUTH_SESSION_COOKIE, "", { path: "/", maxAge: 0 });
    response.cookies.set(AUTH_IS_SUPERUSER_COOKIE, "", { path: "/", maxAge: 0 });
    response.cookies.set(LEGACY_AUTH_IS_SUPERUSER_COOKIE, "", { path: "/", maxAge: 0 });
    return response;
  }

  let allowedPages: string[] = [];
  try {
    const parsed = JSON.parse(decodeURIComponent(pagesRaw));
    if (Array.isArray(parsed)) {
      allowedPages = parsed.filter((p) => typeof p === "string");
    }
  } catch {
    allowedPages = [];
  }

  const deniedRaw =
    request.cookies.get(AUTH_DENIED_PAGES_COOKIE)?.value ??
    request.cookies.get(LEGACY_AUTH_DENIED_PAGES_COOKIE)?.value;
  let deniedPages: string[] = [];
  if (deniedRaw) {
    try {
      const parsed = JSON.parse(decodeURIComponent(deniedRaw));
      if (Array.isArray(parsed)) {
        deniedPages = parsed.filter((p) => typeof p === "string");
      }
    } catch {
      deniedPages = [];
    }
  }

  if (allowedPages.length > 0 && isPathAllowedByPages(pathname, allowedPages, deniedPages)) {
    return NextResponse.next();
  }

  // Cookie permissions do not grant this route (or the cookie is empty/corrupt).
  // Re-check live permissions before sending the user away on a stale cookie.
  const staleAuthzResponse = await resolveStaleAuthz(request, pathname, accessToken, refreshToken);
  if (staleAuthzResponse) {
    return staleAuthzResponse;
  }

  if (allowedPages.length === 0) {
    const url = request.nextUrl.clone();
    url.pathname = "/no-access";
    url.search = "";
    return NextResponse.redirect(url);
  }

  const homeCookie =
    request.cookies.get(AUTH_HOME_ROUTE_COOKIE)?.value ??
    request.cookies.get(LEGACY_AUTH_HOME_ROUTE_COOKIE)?.value;
  const home = homeCookie ? decodeURIComponent(homeCookie) : getHomeRouteFromAllowedPages(allowedPages);

  const url = request.nextUrl.clone();
  url.pathname = home || "/no-access";
  url.search = "";
  return NextResponse.redirect(url);
}

export const config = {
  // Exclude Next.js internals, API routes, and any path containing a dot (static assets).
  matcher: ["/((?!_next/static|_next/image|favicon\\.ico|api|.*\\..*).*)"],
};
