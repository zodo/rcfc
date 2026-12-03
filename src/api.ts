// How the app reaches its API. Straight to the app's own origin, and when that can't be
// reached (Spanish ISPs block Cloudflare's addresses during LaLiga matches, internet still
// on) the same request again through a proxy outside Cloudflare (scripts/proxy/Caddyfile
// on vps-main; the Worker answers CORS for it, worker/cors.ts). Once the proxy got through,
// calls go there first for a while, so a match costs one slow request, not one per call.

/** The proxy for each deployed origin; dev has none. */
const SECOND: Record<string, string> = {
  "https://rcfc.220400.xyz": "https://rcfc-api.220400.xyz",
  "https://rcfc-preview.zzodoo.workers.dev": "https://rcfc-api.220400.xyz/preview",
};
/** A blocked address often drops packets: no answer in this long counts as can't reach. */
export const HEADERS_MS = 6_000;
/** How long calls go through the proxy first once it was needed. */
export const STAY_MS = 30 * 60_000;
const KEY = "rcfc:api-second-until";

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface ApiOptions {
  second?: string;
  fetch?: Fetch;
  now?: () => number;
  /** Where "go through the proxy until" is kept, so a reload during a match remembers it. */
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
}

export function makeApiFetch(o: ApiOptions = {}): Fetch {
  const f: Fetch = o.fetch ?? ((url, init) => fetch(url, init));
  const now = o.now ?? Date.now;
  const store = o.storage ?? null;
  let until = Number(store?.getItem(KEY) ?? 0) || 0;
  const stay = (ms: number) => {
    until = ms;
    if (ms) store?.setItem(KEY, String(ms));
    else store?.removeItem(KEY);
  };

  /** One try; the caller's signal still aborts it, body included; no headers in HEADERS_MS aborts it. */
  async function attempt(url: string, init: RequestInit): Promise<Response> {
    const ctl = new AbortController();
    const outer = init.signal;
    if (outer?.aborted) throw outer.reason;
    outer?.addEventListener("abort", () => ctl.abort(outer.reason), { once: true });
    const timer = setTimeout(() => ctl.abort(new DOMException("no answer", "TimeoutError")), HEADERS_MS);
    try {
      return await f(url, { ...init, signal: ctl.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  return async (path, init = {}) => {
    const second = o.second;
    if (!second) return f(path, init);
    const viaSecond = until > now();
    const [first, then] = viaSecond ? [second + path, path] : [path, second + path];
    try {
      return await attempt(first, init);
    } catch (e) {
      // Only "couldn't reach it": an HTTP answer, even an error, came back above. The caller giving up isn't one.
      if (init.signal?.aborted) throw e;
      let res: Response;
      try {
        res = await attempt(then, init);
      } catch {
        throw e;
      }
      stay(viaSecond ? 0 : now() + STAY_MS);
      return res;
    }
  };
}

function localStore(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** The app's API calls: relative paths ("/api/…"). */
export const apiFetch: Fetch = makeApiFetch({
  second: typeof location === "undefined" ? undefined : SECOND[location.origin],
  storage: localStore(),
});
