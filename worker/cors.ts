// CORS for the app's own origin on the paths the client calls. Requests normally come
// same-origin; on a network that blocks Cloudflare's addresses they come through the
// proxy at rcfc-api.220400.xyz (scripts/proxy/Caddyfile, src/api.ts), a different
// origin, so the browser asks first. The proxy only forwards: this answers for it.
import { publicPath } from "./api";

/** The paths the client fetches (src/api.ts); the connector's OAuth paths keep their own CORS. */
export function corsPath(pathname: string): boolean {
  return pathname.startsWith("/api/") || pathname === "/oauth/check";
}

function allowed(request: Request, appOrigin: string | undefined): string | null {
  const origin = request.headers.get("origin");
  return origin && appOrigin && origin === appOrigin ? origin : null;
}

/** The preflight for a cross-origin call from the app; null when this isn't one. */
export function preflight(request: Request, appOrigin: string | undefined): Response | null {
  if (request.method !== "OPTIONS") return null;
  const path = new URL(request.url).pathname;
  // The words API takes a key, never cookies: any page may call it.
  if (publicPath(path))
    return new Response(null, {
      status: 204,
      headers: { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, POST", "access-control-allow-headers": "authorization, content-type", "access-control-max-age": "86400" },
    });
  if (!corsPath(path)) return null;
  const origin = allowed(request, appOrigin);
  if (!origin) return new Response(null, { status: 403 });
  return new Response(null, {
    status: 204,
    headers: {
      "access-control-allow-origin": origin,
      "access-control-allow-methods": "GET, POST",
      "access-control-allow-headers": "content-type, x-user-code",
      "access-control-max-age": "86400",
      vary: "origin",
    },
  });
}

/** The response, readable by the app when it came from another origin. */
export function withCors(request: Request, res: Response, appOrigin: string | undefined): Response {
  const origin = allowed(request, appOrigin);
  if (!origin || res.headers.has("access-control-allow-origin") || !corsPath(new URL(request.url).pathname)) return res;
  const headers = new Headers(res.headers);
  headers.set("access-control-allow-origin", origin);
  headers.append("vary", "origin");
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}
