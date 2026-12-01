// Which HTTP routes of Better Auth Infrastructure (`dash()` from @better-auth/infra) may be reached.
//
// dash() registers ~90 `/dash/*` and `/events/*` endpoints, including execute-adapter (generic read/write on any table,
// session tokens and password hashes included), impersonate-user, set-password, update-user, delete-user, export-users
// and role changes. They are NOT protected by this app's roles, audit log or rate limits: the only check is a JWT
// issued by Better Auth's own servers carrying a hash of BETTER_AUTH_API_KEY. Whoever controls the Better Auth
// dashboard account is therefore a full database administrator for as long as those routes are reachable.
//
// So the route surface is an ALLOWLIST. Today it holds exactly one route, the read-only "does this site own this API
// key" check that Dash ownership verification uses. Everything else answers 404 before Better Auth sees it (the route
// handler), and the plugin's own non-parameterised paths are also in Better Auth's `disabledPaths` (create.ts).
// Widening this list is a security decision: add a route here only after reviewing what it returns or changes.
//
// Pure module (no server-only imports) so tests and the route handler can share it.

/** The only Better Auth Infra routes that may be called over HTTP, relative to the auth base path. */
export const INFRA_ALLOWED_PATHS: readonly string[] = ["/dash/validate"];

export const AUTH_BASE_PATH = "/api/auth";

/** Path prefixes owned by the infra plugin. Any request under them is blocked unless allowlisted. */
const INFRA_PREFIXES = ["/dash", "/events"] as const;

/**
 * Normalise an incoming pathname the way a router might: percent-decode (repeatedly, so double-encoding can't hide
 * a segment), fold case, collapse repeated slashes and drop a trailing slash. Malformed encoding returns null.
 */
function normalise(pathname: string): string | null {
  let p = pathname;
  for (let i = 0; i < 3; i++) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(p);
    } catch {
      return null;
    }
    if (decoded === p) break;
    p = decoded;
  }
  p = p.replace(/\\/g, "/").replace(/\/{2,}/g, "/").toLowerCase();
  return p.length > 1 ? p.replace(/\/+$/, "") : p;
}

/**
 * True when a request path (as in `new URL(request.url).pathname`) targets the infra plugin and is not allowlisted.
 * Deliberately over-broad: it blocks any path that merely STARTS with `/dash` or `/events` after the auth base path
 * (so `/dash-x`, `/dash/validate/../user`, `/DASH/user`, `/%64ash/user` and `/dash//user` are all blocked).
 */
export function isBlockedInfraPath(pathname: string): boolean {
  // The one allowed route is matched on the RAW path, exactly. Any variant (case, slashes, encoding, dots) is not it.
  if (INFRA_ALLOWED_PATHS.some((allowed) => pathname === `${AUTH_BASE_PATH}${allowed}`)) return false;
  const p = normalise(pathname);
  if (p === null) return true; // malformed percent-encoding: never a legitimate auth route
  // Judge both the normalised path and its dot-segment-resolved form, so `/x/../dash/user` is seen as `/dash/user`.
  const resolved = normalise(new URL(p, "http://x").pathname);
  if (resolved === null) return true;
  return [p, resolved].some((candidate) => {
    const rel = candidate.startsWith(`${AUTH_BASE_PATH}/`) || candidate === AUTH_BASE_PATH ? candidate.slice(AUTH_BASE_PATH.length) : candidate;
    return INFRA_PREFIXES.some((prefix) => rel.startsWith(prefix));
  });
}
