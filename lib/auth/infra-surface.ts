// Which HTTP routes of Better Auth Infrastructure (`dash()` from @better-auth/infra) may be reached.
//
// dash() registers ~90 `/dash/*` and `/events/*` endpoints, including execute-adapter (generic read/write on any table,
// session tokens and password hashes included), impersonate-user, set-password, update-user, delete-user, export-users
// and role changes. They are NOT protected by this app's roles, audit log or rate limits: the only check is a JWT
// issued by Better Auth's own servers carrying a hash of BETTER_AUTH_API_KEY. Whoever controls the Better Auth
// dashboard account is therefore a full database administrator for as long as those routes are reachable.
//
// So the route surface is an ALLOWLIST. Today it holds exactly two read-only routes: "/dash/validate" (does this site
// own this API key) and "/dash/config" (which plugins and settings exist; Dash uses it to confirm the plugin is
// enabled). Everything else answers 404 before Better Auth sees it (the route handler), and the plugin's own
// non-parameterised paths are also in Better Auth's `disabledPaths` (create.ts).
//
// /dash/config echoes every plugin's options, and the dash plugin's own options hold the plaintext API key (`apiKeys`
// is an array, which the plugin's own redaction misses). So its response never leaves the server as the plugin built it:
// the route handler passes it through `scrubInfraResponse` below, which keeps only the dash plugin's two non-secret
// settings (DASH_SAFE_OPTIONS), strips every API key property, and fails closed.
// Widening this list is a security decision: add a route here only after reviewing what it returns or changes.
//
// Pure module (no server-only imports) so tests and the route handler can share it.

/** The only Better Auth Infra routes that may be called over HTTP, relative to the auth base path. Read-only both. */
export const INFRA_ALLOWED_PATHS: readonly string[] = ["/dash/validate", "/dash/config"];

/** Allowed routes whose response must be scrubbed before it leaves the server (exact paths, relative to the base path). */
export const INFRA_SCRUBBED_PATHS: readonly string[] = ["/dash/config"];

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

/** True when `pathname` (as in `new URL(request.url).pathname`) is a route whose response must be scrubbed. */
export function isScrubbedInfraPath(pathname: string): boolean {
  return INFRA_SCRUBBED_PATHS.some((p) => pathname === `${AUTH_BASE_PATH}${p}`);
}

const API_KEY_NAME = /^api[-_ ]?keys?$/i;

/**
 * The only parts of the dash plugin's `options` that may leave the server: two feature settings with no secrets in them.
 * An ALLOWLIST on purpose: everything else the plugin keeps there (apiUrl, kvUrl, apiKey, apiKeys, apiOptions.headers,
 * kvOptions.headers, anything added in a later version) stays on the server.
 */
export const DASH_SAFE_OPTIONS: readonly string[] = ["activityTracking", "managedDirectorySync"];

function pickDashOptions(options: unknown): Record<string, unknown> {
  if (options === null || typeof options !== "object" || Array.isArray(options)) return {};
  const src = options as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of DASH_SAFE_OPTIONS) if (Object.hasOwn(src, k)) out[k] = scrubInfraConfig(src[k]); // still stripped of key-named properties
  return out;
}

/**
 * Deep copy of a parsed /dash/config body without anything that can carry the API key:
 *  - every property named apiKey / apiKeys / api_key / api-key (any case), at any depth, whatever its value (string, array, object);
 *  - the dash plugin's `options` (`id: "dash"`) reduced to DASH_SAFE_OPTIONS.
 */
export function scrubInfraConfig(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(scrubInfraConfig);
  if (value === null || typeof value !== "object") return value;
  const obj = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (API_KEY_NAME.test(k)) continue;
    out[k] = k === "options" && obj.id === "dash" ? pickDashOptions(v) : scrubInfraConfig(v);
  }
  return out;
}

/** The individual keys inside a BETTER_AUTH_API_KEY value (the plugin accepts a comma separated list). */
export function infraSecrets(apiKeyValue: string | undefined): string[] {
  return (apiKeyValue ?? "").split(",").map((k) => k.trim()).filter(Boolean);
}

/** True when `text` (serialised JSON) contains `secret` as written OR as JSON escapes it (quotes, backslashes, control characters). */
function containsSecret(text: string, secret: string): boolean {
  return text.includes(secret) || text.includes(JSON.stringify(secret).slice(1, -1));
}

const SCRUB_FAILED = () => new Response(null, { status: 502, headers: { "Cache-Control": "no-store" } });
// Describe the old body, so these must not be copied onto the rebuilt one.
const BODY_HEADERS = ["content-length", "content-encoding", "transfer-encoding", "content-type", "etag", "content-md5"];

/**
 * The response of a scrubbed route, rebuilt without the API key. FAILS CLOSED:
 *  - status exactly 200 is the only success: any other 1xx/2xx/3xx (a redirect, 204, 206...) answers 502 with no body, never
 *    passing the upstream body or `Location` through;
 *  - a body that is not JSON, cannot be read, or (after scrubbing) still contains any configured key, as written or
 *    JSON-escaped, answers 502 with no body.
 * Legitimate upstream errors (4xx/5xx) carry no configuration and are returned untouched. Every other header (CORS,
 * security headers, cookies) is kept; the body headers are replaced and `Cache-Control` is always `no-store`.
 */
export async function scrubInfraResponse(res: Response, secrets: readonly string[]): Promise<Response> {
  if (res.status >= 400) return res;
  if (res.status !== 200) return SCRUB_FAILED();
  try {
    const body = JSON.stringify(scrubInfraConfig(await res.json()));
    if (secrets.some((secret) => containsSecret(body, secret))) return SCRUB_FAILED();
    const headers = new Headers(res.headers);
    for (const h of BODY_HEADERS) headers.delete(h);
    headers.set("content-type", "application/json");
    headers.set("cache-control", "no-store");
    return new Response(body, { status: 200, statusText: res.statusText, headers });
  } catch {
    return SCRUB_FAILED();
  }
}
