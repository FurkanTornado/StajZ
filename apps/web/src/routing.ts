import { useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";
import type { Role, SessionUser } from "@stajz/contracts";

export type PageContext = {
  user: SessionUser | null;
  csrfToken: string | null;
  params: Readonly<Record<string, string>>;
  navigate(path: string): void;
};

export type FeatureRoute = {
  /** Değişken parça iki noktayla yazılır: /basvurular/:applicationId */
  path: string;
  /** "public" sayfalar oturumsuz da açılır. */
  access: "public" | readonly Role[];
  /** Verilirse sayfa üst menüde görünür. */
  navLabel?: string;
  /** Verilirse sayfa üstteki koyu alanla tam genişlikte bütünleşir. */
  fullBleed?: boolean;
  render(context: PageContext): ReactNode;
};

export function matchPath(pattern: string, pathname: string): Record<string, string> | null {
  const expected = pattern.split("/").filter(Boolean);
  const actual = pathname.split("/").filter(Boolean);
  if (expected.length !== actual.length) return null;
  const params: Record<string, string> = {};
  for (const [index, part] of expected.entries()) {
    const value = actual[index] ?? "";
    if (part.startsWith(":")) {
      try {
        params[part.slice(1)] = decodeURIComponent(value);
      } catch {
        return null;
      }
    } else if (part !== value) return null;
  }
  return params;
}

export function canOpen(route: FeatureRoute, user: SessionUser | null): boolean {
  if (route.access === "public") return true;
  return user !== null && user.roles.some((role) => route.access.includes(role));
}

export function findRoute(routes: readonly FeatureRoute[], pathname: string, user: SessionUser | null) {
  for (const route of routes) {
    const params = matchPath(route.path, pathname);
    if (params !== null && canOpen(route, user)) return { route, params };
  }
  return null;
}

export function usePathname(): [string, (path: string) => void] {
  const [pathname, setPathname] = useState(() => window.location.pathname);
  useEffect(() => {
    const update = () => setPathname(window.location.pathname);
    window.addEventListener("popstate", update);
    return () => window.removeEventListener("popstate", update);
  }, []);
  const navigate = useCallback((path: string) => {
    window.history.pushState(null, "", path);
    setPathname(window.location.pathname);
    window.scrollTo(0, 0);
  }, []);
  return [pathname, navigate];
}
