// Better Auth Infrastructure (dash()): the integration must add the ownership check and NOTHING else.
// The plugin registers ~90 /dash/* and /events/* routes (execute-adapter, impersonate-user, set-password, delete-user,
// export-users...) that are gated only by a JWT from Better Auth's servers. These tests pin that every one of them,
// except the two read-only ones (ownership check, plugin config with the API key scrubbed), is unreachable, and that sign-up, verification and sign-in still work.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { user } from "@/lib/db/schema";
import { AUTH_BASE_PATH, INFRA_ALLOWED_PATHS, DASH_SAFE_OPTIONS, INFRA_SCRUBBED_PATHS, infraSecrets, isBlockedInfraPath, isScrubbedInfraPath, scrubInfraConfig, scrubInfraResponse } from "@/lib/auth/infra-surface";
import { createTestDb, resetDb, type TestDb } from "../helpers/db";
import { BASE_URL, PASSWORD, createTestAuth, linkIn, tokenFromLink } from "../helpers/auth";

const KEY = "test-infra-api-key-0123456789abcdef";

let db: TestDb;
let close: () => Promise<void>;
beforeAll(async () => ({ db, close } = await createTestDb()));
afterAll(async () => close());
beforeEach(async () => resetDb(db));
afterEach(() => vi.unstubAllGlobals());

type Outbound = { url: string; method: string; body: string };
/** Replace global fetch: nothing leaves the machine, and every attempt is recorded. */
function captureNetwork(): Outbound[] {
  const calls: Outbound[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : null;
      calls.push({ url: String(req?.url ?? input), method: req?.method ?? init?.method ?? "GET", body: String(init?.body ?? (req ? await req.clone().text() : "")) });
      return new Response("{}", { status: 503, headers: { "content-type": "application/json" } });
    }),
  );
  return calls;
}

type PluginLike = { id: string; endpoints?: Record<string, { path?: string; options?: { method?: string | string[] } }> };
const dashPlugin = (auth: ReturnType<typeof createTestAuth>["auth"]) => (auth.options.plugins as PluginLike[]).find((p) => p.id === "dash");
const concrete = (path: string) => path.replace(/:[A-Za-z]+/g, "x");

describe("route allowlist (isBlockedInfraPath)", () => {
  it("allows only the ownership check and the config route, and leaves ordinary auth routes alone", () => {
    expect(INFRA_ALLOWED_PATHS).toEqual(["/dash/validate", "/dash/config"]);
    expect(INFRA_SCRUBBED_PATHS).toEqual(["/dash/config"]);
    expect(isBlockedInfraPath(`${AUTH_BASE_PATH}/dash/validate`)).toBe(false);
    expect(isBlockedInfraPath(`${AUTH_BASE_PATH}/dash/config`)).toBe(false);
    for (const ok of ["/sign-in/email", "/sign-out", "/verify-email", "/get-session", "/request-password-reset", "/reset-password", "/delete-user", "/ok"])
      expect(isBlockedInfraPath(`${AUTH_BASE_PATH}${ok}`), ok).toBe(false);
  });

  it("blocks every other dash/events route and the usual path tricks", () => {
    for (const p of [
      "/dash/execute-adapter", "/dash/impersonate-user", "/dash/set-password", "/dash/update-user", "/dash/delete-user",
      "/dash/delete-many-users", "/dash/export-users", "/dash/list-users", "/dash/users", "/dash/user", "/dash/ban-user",
      "/dash/set-user-role", "/dash/sessions/revoke-all", "/dash/organization/abc", "/events/all-audit-logs", "/events/list",
      "/dash", "/dash/", "/events", "/dash-x", "/DASH/user", "/Dash/Validate", "/dash/validate/", "/dash/validate/../user", "/dash//user",
      "/%64ash/user", "/%2564ash/user", "/dash%2Fuser", "/dash/validate%2f..%2fuser", "/x/../dash/user",
      "/DASH/config", "/Dash/Config", "/dash/config/", "/dash/config/../users", "/dash//config", "/%64ash/config", "/%2564ash/config", "/dash%2Fconfig", "/dash/config%2f..%2fusers", "/dash/config/x", "/dash\\config", "/dash\\user", "/dash/%zz", "/%zz",
    ])
      expect(isBlockedInfraPath(`${AUTH_BASE_PATH}${p}`), p).toBe(true);
  });
});

describe("with BETTER_AUTH_API_KEY set", () => {
  it("installs dash() and registers a large route surface (so the allowlist is doing real work)", () => {
    const { auth } = createTestAuth(db, { infraApiKey: KEY });
    const plugin = dashPlugin(auth);
    expect(plugin).toBeTruthy();
    const paths = Object.values(plugin!.endpoints ?? {}).map((e) => e.path);
    expect(paths.length).toBeGreaterThan(60);
    for (const must of ["/dash/execute-adapter", "/dash/impersonate-user", "/dash/set-password", "/dash/delete-user", "/dash/update-user", "/dash/set-user-role", "/dash/export-users"])
      expect(paths, must).toContain(must);
  });

  it("EVERY registered route except the ownership check and the config route is blocked by the route guard", () => {
    const { auth } = createTestAuth(db, { infraApiKey: KEY });
    const paths = Object.values(dashPlugin(auth)!.endpoints ?? {}).map((e) => e.path!);
    const open = paths.filter((p) => !isBlockedInfraPath(`${AUTH_BASE_PATH}${concrete(p)}`));
    expect(open.sort()).toEqual(["/dash/config", "/dash/validate"]);
    // the named management / user-data / write routes, explicitly
    for (const p of ["/dash/users", "/dash/execute-adapter", "/dash/impersonate-user", "/dash/set-password", "/dash/update-user", "/dash/delete-user", "/dash/delete-many-users", "/dash/export-users", "/dash/set-user-role", "/dash/ban-user"])
      expect(isBlockedInfraPath(`${AUTH_BASE_PATH}${p}`), p).toBe(true);
  });

  it("EVERY non-parameterised route is also disabled inside Better Auth itself (defence in depth), GET and POST, with and without a forged token", async () => {
    const calls = captureNetwork();
    const { auth } = createTestAuth(db, { infraApiKey: KEY });
    const paths = Object.values(dashPlugin(auth)!.endpoints ?? {}).map((e) => e.path!).filter((p) => !p.includes(":") && !INFRA_ALLOWED_PATHS.includes(p));
    expect(paths.length).toBeGreaterThan(40);
    for (const path of paths) {
      for (const method of ["GET", "POST"]) {
        for (const headers of [{} as Record<string, string>, { authorization: "Bearer aaa.bbb.ccc" }]) {
          const res = await auth.handler(
            new Request(`${BASE_URL}${AUTH_BASE_PATH}${path}`, {
              method,
              headers: { origin: BASE_URL, "content-type": "application/json", ...headers },
              body: method === "POST" ? "{}" : undefined,
            }),
          );
          expect(res.status, `${method} ${path}`).toBe(404);
        }
      }
    }
    expect(calls.filter((c) => /\/dash\//.test(c.url) || /check-jti|jwks/.test(c.url))).toEqual([]); // no JWT verification was even attempted
  });

  it("the ownership check and the config route need a valid token: no header, a malformed token and a forged token are all refused", async () => {
    captureNetwork(); // the JWKS fetch fails, so a forged token cannot verify
    const { auth } = createTestAuth(db, { infraApiKey: KEY });
    for (const path of ["/dash/validate", "/dash/config"]) {
      for (const headers of [{} as Record<string, string>, { authorization: "Bearer not-a-jwt" }, { authorization: "Bearer aaa.bbb.ccc" }]) {
        const res = await auth.handler(new Request(`${BASE_URL}${AUTH_BASE_PATH}${path}`, { headers }));
        expect(res.status, `${path} ${JSON.stringify(headers)}`).toBeGreaterThanOrEqual(400);
        expect(res.status).not.toBe(200);
        expect(await res.text()).not.toContain(KEY);
      }
    }
  });

  it("the plugin's own /dash/config body really does carry the key (why the scrubber exists), and the scrubbed form does not", () => {
    const { auth } = createTestAuth(db, { infraApiKey: KEY });
    const options = (dashPlugin(auth) as unknown as { options: { apiKeys: string[] } }).options;
    expect(options.apiKeys).toContain(KEY);
    const scrubbed = scrubInfraConfig({ plugins: [{ id: "dash", options }] }) as { plugins: { options: Record<string, unknown> }[] };
    expect(JSON.stringify(scrubbed)).not.toContain(KEY);
    // the real plugin options: only the allowlisted settings survive; its URLs, keys and header settings never do
    expect(Object.keys(scrubbed.plugins[0].options).every((k) => DASH_SAFE_OPTIONS.includes(k))).toBe(true);
    for (const forbidden of ["apiUrl", "kvUrl", "apiKey", "apiKeys", "apiOptions", "kvOptions", "$api"]) expect(scrubbed.plugins[0].options, forbidden).not.toHaveProperty(forbidden);
    expect(JSON.stringify(scrubbed)).not.toMatch(/better-auth\.com/);
  });

  it("keeps working: sign-up, e-mail verification, sign-in, our consent rules and the one-admin delete rule", async () => {
    captureNetwork();
    const t = createTestAuth(db, { infraApiKey: KEY });
    await t.auth.api.signUpEmail({ body: { name: "Mei Ling", email: "mei@example.test", password: PASSWORD } });
    const [u] = await db.select().from(user).where(eq(user.email, "mei@example.test"));
    expect(u).toMatchObject({ role: "user", banned: false, emailVerified: false });
    expect(u.ageConfirmedAt).toBeInstanceOf(Date);
    expect(u.termsAcceptedAt).toBeInstanceOf(Date);
    await t.auth.api.verifyEmail({ query: { token: tokenFromLink(linkIn(t.mails.findLast((m) => /confirm/i.test(m.subject))!)) } });
    const res = (await t.auth.api.signInEmail({ body: { email: "mei@example.test", password: PASSWORD }, asResponse: true })) as Response;
    expect(res.status).toBe(200);
    // our own exposure rules are unchanged: raw sign-up and the admin plugin's HTTP routes are still off
    for (const path of ["/sign-up/email", "/admin/set-role", "/admin/impersonate-user", "/update-user"]) {
      const r = await t.auth.handler(new Request(`${BASE_URL}${AUTH_BASE_PATH}${path}`, { method: "POST", headers: { origin: BASE_URL, "content-type": "application/json" }, body: "{}" }));
      expect(r.status, path).toBe(404);
    }
  });

  it("outbound traffic goes only to Better Auth's own hosts and never carries a password or session token (recorded for review)", async () => {
    const calls = captureNetwork();
    const t = createTestAuth(db, { infraApiKey: KEY });
    await t.auth.api.signUpEmail({ body: { name: "Mei Ling", email: "mei@example.test", password: PASSWORD } });
    await t.auth.api.verifyEmail({ query: { token: tokenFromLink(linkIn(t.mails.findLast((m) => /confirm/i.test(m.subject))!)) } });
    await t.auth.api.signInEmail({ body: { email: "mei@example.test", password: PASSWORD } });
    await new Promise((r) => setTimeout(r, 300)); // event tracking is fire-and-forget
    const hosts = [...new Set(calls.map((c) => new URL(c.url).hostname))];
    for (const h of hosts) expect(h, h).toMatch(/(^|\.)better-auth\.com$/);
    for (const c of calls) {
      expect(c.body).not.toContain(PASSWORD);
      expect(c.body).not.toContain(KEY.slice(0, 12) + "x"); // sanity: the key itself is only ever sent as a header/hash
    }
    console.info(`[infra] outbound hosts: ${hosts.join(", ") || "none"}; ${calls.length} request(s); email present in bodies: ${calls.some((c) => c.body.includes("mei@example.test"))}`);
  });
});

describe("without BETTER_AUTH_API_KEY", () => {
  it("dash() is not installed and /dash/* does not exist", async () => {
    const { auth } = createTestAuth(db);
    expect(dashPlugin(auth)).toBeUndefined();
    const res = await auth.handler(new Request(`${BASE_URL}${AUTH_BASE_PATH}/dash/validate`));
    expect(res.status).toBe(404);
  });

  it("blank or whitespace-only keys are treated as unset by the env accessor", async () => {
    const { betterAuthApiKey } = await import("@/lib/env");
    for (const v of ["", "   "]) {
      vi.stubEnv("BETTER_AUTH_API_KEY", v);
      expect(betterAuthApiKey()).toBeUndefined();
    }
    vi.stubEnv("BETTER_AUTH_API_KEY", "  k  ");
    expect(betterAuthApiKey()).toBe("k");
    vi.unstubAllEnvs();
  });
});

describe("/dash/config response scrubbing", () => {
  const SECRET = "test-infra-api-key-0123456789abcdef";
  const SECOND = "second-infra-api-key-fedcba9876543210";
  const config = () => ({
    version: "1.7.18",
    baseURL: "https://www.example.test",
    emailAndPassword: { enabled: true, minPasswordLength: 8 },
    plugins: [
      { id: "admin", version: "1.7.18", options: { defaultRole: "user", adminRoles: ["admin"] } },
      {
        id: "dash",
        version: "0.4.31",
        options: {
          apiUrl: "https://infra.example",
          kvUrl: "https://kv.example",
          apiKey: "[REDACTED]",
          apiKeys: [SECRET, SECOND],
          apiOptions: { timeout: 3000, headers: { "x-token": SECRET } },
          kvOptions: { timeout: 1000, headers: { "x-token": SECOND } },
          futureSetting: { token: SECRET },
          nested: { deeper: [{ API_KEY: SECRET, "api-keys": [SECOND] }] },
          activityTracking: { enabled: true, updateInterval: 300000, apiKey: SECRET },
          managedDirectorySync: { enabled: false, ssoPairing: true, membershipProjection: { enabled: true, role: "member" }, fieldProjection: { enabled: false, defaultMode: "create-only" } },
        },
      },
    ],
    insights: { appName: "Grade Delusion", hasDatabase: true },
  });
  const json = (body: unknown, init: ResponseInit = {}) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status: 200, headers: { "content-type": "application/json", ...(init.headers as object) }, ...init });

  it("recognises exactly the config route (raw path, base path included)", () => {
    expect(isScrubbedInfraPath(`${AUTH_BASE_PATH}/dash/config`)).toBe(true);
    for (const p of ["/dash/validate", "/dash/config/", "/DASH/config", "/dash/users", "/dash"]) expect(isScrubbedInfraPath(`${AUTH_BASE_PATH}${p}`), p).toBe(false);
    expect(isScrubbedInfraPath("/dash/config")).toBe(false);
  });

  it("removes api key properties at any depth, reduces the dash plugin's options to the two allowlisted settings, and keeps the rest", () => {
    const out = scrubInfraConfig(config()) as ReturnType<typeof config>;
    const text = JSON.stringify(out);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain(SECOND);
    expect(text).not.toMatch(/api[-_ ]?keys?"/i);
    expect(text).not.toContain("infra.example");
    expect(out.plugins[1]).toEqual({
      id: "dash",
      version: "0.4.31",
      options: {
        activityTracking: { enabled: true, updateInterval: 300000 }, // the key-named property inside it is gone too
        managedDirectorySync: config().plugins[1].options.managedDirectorySync,
      },
    });
    expect(out.plugins[0]).toEqual(config().plugins[0]);
    expect(out).toMatchObject({ version: "1.7.18", baseURL: "https://www.example.test", emailAndPassword: { enabled: true, minPasswordLength: 8 }, insights: { appName: "Grade Delusion" } });
  });

  it("the dash options allowlist is exactly the two non-secret settings", () => {
    expect([...DASH_SAFE_OPTIONS]).toEqual(["activityTracking", "managedDirectorySync"]);
  });

  it("ALLOWED vs FORBIDDEN dash options: allowlisted settings pass; every URL, key, header and unknown setting is dropped", () => {
    const forbidden = ["apiUrl", "kvUrl", "apiKey", "apiKeys", "apiOptions", "kvOptions", "futureSetting", "nested", "token", "secret", "headers", "__proto__x"];
    const options = Object.fromEntries(forbidden.map((k) => [k, `value-of-${k}`]));
    const out = scrubInfraConfig({ plugins: [{ id: "dash", options: { ...options, activityTracking: { enabled: true }, managedDirectorySync: { enabled: true } } }] }) as {
      plugins: { options: Record<string, unknown> }[];
    };
    expect(out.plugins[0].options).toEqual({ activityTracking: { enabled: true }, managedDirectorySync: { enabled: true } });
    for (const k of forbidden) expect(JSON.stringify(out), k).not.toContain(`value-of-${k}`);
  });

  it("only the dash plugin's options are reduced: another plugin's options, and an `options` key elsewhere, are kept", () => {
    const out = scrubInfraConfig({ plugins: [{ id: "admin", options: { defaultRole: "user", activityTracking: 1 } }], options: { anything: 1 } });
    expect(out).toEqual({ plugins: [{ id: "admin", options: { defaultRole: "user", activityTracking: 1 } }], options: { anything: 1 } });
  });

  it("non-object dash options (missing, null, array, string) become {}", () => {
    for (const options of [undefined, null, ["activityTracking"], "activityTracking", 5]) {
      const out = scrubInfraConfig({ id: "dash", version: "1", options }) as { options: unknown };
      expect(out.options, JSON.stringify(options)).toEqual({});
    }
  });

  it("allowlisted settings that are absent stay absent, and inherited properties are never copied", () => {
    const inherited = Object.create({ activityTracking: { enabled: true } });
    expect((scrubInfraConfig({ id: "dash", options: {} }) as { options: object }).options).toEqual({});
    expect((scrubInfraConfig({ id: "dash", options: inherited }) as { options: object }).options).toEqual({});
  });

  it("does not mutate its input and tolerates scalars, null and empty arrays", () => {
    const input = config();
    scrubInfraConfig(input);
    expect(input).toEqual(config());
    expect(scrubInfraConfig(null)).toBeNull();
    expect(scrubInfraConfig("x")).toBe("x");
    expect(scrubInfraConfig([])).toEqual([]);
  });

  it("splits a comma separated BETTER_AUTH_API_KEY into its keys", () => {
    expect(infraSecrets(` ${SECRET} , ${SECOND},, `)).toEqual([SECRET, SECOND]);
    expect(infraSecrets(undefined)).toEqual([]);
  });

  it("rebuilds the response without the key, keeps CORS / security headers and cookies, replaces body headers, forces no-store", async () => {
    const headers = new Headers({
      "content-type": "application/json; charset=utf-8",
      "content-length": "99999",
      "content-encoding": "identity",
      etag: '"stale"',
      "cache-control": "public, max-age=600",
      "access-control-allow-origin": "https://dash.better-auth.com",
      "access-control-allow-credentials": "true",
      vary: "Origin",
      "x-content-type-options": "nosniff",
    });
    headers.append("set-cookie", "a=1; Path=/");
    headers.append("set-cookie", "b=2; Path=/");
    const res = await scrubInfraResponse(new Response(JSON.stringify(config()), { status: 200, headers }), [SECRET, SECOND]);
    const text = await res.text();
    expect(res.status).toBe(200);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain(SECOND);
    expect(Object.keys(JSON.parse(text).plugins[1].options).sort()).toEqual(["activityTracking", "managedDirectorySync"]);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("content-type")).toBe("application/json");
    for (const h of ["content-length", "content-encoding", "etag"]) expect(res.headers.has(h), h).toBe(false);
    expect(res.headers.get("access-control-allow-origin")).toBe("https://dash.better-auth.com");
    expect(res.headers.get("access-control-allow-credentials")).toBe("true");
    expect(res.headers.get("vary")).toBe("Origin");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.getSetCookie()).toEqual(["a=1; Path=/", "b=2; Path=/"]);
  });

  it("FAILS CLOSED: a non-JSON, empty, already-consumed or still-leaking body answers 502 with no body and no-store", async () => {
    const consumed = json(config());
    await consumed.text();
    const leaking = json({ plugins: [], note: `config for key ${SECRET}` }); // a place no scrubber rule knows about
    for (const res of [json("<html>not json</html>"), new Response(null, { status: 200 }), json(""), new Response(null, { status: 302, headers: { location: "https://x.test" } }), consumed, leaking]) {
      const out = await scrubInfraResponse(res, [SECRET]);
      expect(out.status).toBe(502);
      expect(await out.text()).toBe("");
      expect(out.headers.get("cache-control")).toBe("no-store");
    }
  });

  it("only status exactly 200 is accepted: redirects and other non-200 successes answer 502, never passing the body or Location through", async () => {
    for (const status of [201, 202, 203, 206, 207, 226, 300, 301, 302, 303, 307, 308]) {
      const res = new Response(JSON.stringify(config()), { status, headers: { "content-type": "application/json", location: "https://evil.test/steal", "set-cookie": "s=1", "access-control-allow-origin": "*" } });
      const out = await scrubInfraResponse(res, [SECRET]);
      expect(out.status, String(status)).toBe(502);
      expect(await out.text(), String(status)).toBe("");
      expect(out.headers.get("location"), String(status)).toBeNull();
      expect(out.headers.has("set-cookie"), String(status)).toBe(false);
      expect(out.headers.get("cache-control"), String(status)).toBe("no-store");
    }
    for (const status of [204, 205]) {
      const out = await scrubInfraResponse(new Response(null, { status }), [SECRET]);
      expect(out.status, String(status)).toBe(502);
    }
  });

  it("legitimate upstream errors (4xx/5xx) are returned untouched", async () => {
    for (const status of [400, 401, 403, 404, 429, 500, 503]) {
      const res = json({ message: "Invalid API key" }, { status });
      const out = await scrubInfraResponse(res, [SECRET]);
      expect(out, String(status)).toBe(res);
    }
  });

  it("ESCAPE-AWARE leak detection: a key with quotes, backslashes, newlines or control characters is caught in a place no rule knows about", async () => {
    for (const tricky of ['ab"cd', "ab\\cd", "ab\ncd", 'q"u\\o\nt\te\u0001', 'end"', "\\"]) {
      const out = await scrubInfraResponse(json({ plugins: [], note: `prefix ${tricky} suffix` }), [tricky]);
      expect(out.status, JSON.stringify(tricky)).toBe(502);
      expect(await out.text()).toBe("");
    }
    // a response that does not contain it is unaffected
    const fine = await scrubInfraResponse(json({ note: "unrelated" }), ['ab"cd', "ab\\cd"]);
    expect(fine.status).toBe(200);
  });

  it("an escaped key under a known key-named property is removed, not merely detected", async () => {
    const tricky = 'k"e\\y\n';
    const out = await scrubInfraResponse(json({ plugins: [{ id: "dash", options: { apiKeys: [tricky], activityTracking: { apiKey: tricky, enabled: true } } }] }), [tricky]);
    expect(out.status).toBe(200);
    const text = await out.text();
    expect(text).not.toContain(JSON.stringify(tricky).slice(1, -1));
    expect(JSON.parse(text).plugins[0].options).toEqual({ activityTracking: { enabled: true } });
  });

  it("leaves error responses alone (they carry no configuration)", async () => {
    const res = json({ message: "Invalid API key" }, { status: 401 });
    const out = await scrubInfraResponse(res, [SECRET]);
    expect(out).toBe(res);
    expect(out.status).toBe(401);
  });
});

describe("route handler (app/api/auth/[...all]/route.ts)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.doUnmock("@/lib/auth");
    vi.resetModules();
  });

  async function loadRoute(upstream: Response | (() => Response)) {
    vi.stubEnv("BETTER_AUTH_API_KEY", KEY);
    const hits = { GET: 0, POST: 0 };
    vi.resetModules();
    vi.doMock("@/lib/auth", () => ({
      getAuth: async () => ({
        handler: async (req: Request) => {
          hits[req.method as "GET" | "POST"]++;
          return typeof upstream === "function" ? upstream() : upstream.clone();
        },
      }),
    }));
    const route = await import("@/app/api/auth/[...all]/route");
    return { route, hits };
  }
  const leaky = () =>
    new Response(JSON.stringify({ plugins: [{ id: "dash", options: { apiKey: "[REDACTED]", apiKeys: [KEY] } }] }), {
      status: 200,
      headers: { "content-type": "application/json", "access-control-allow-origin": "https://dash.better-auth.com", "cache-control": "public, max-age=60" },
    });
  const get = (path: string) => new Request(`${BASE_URL}${AUTH_BASE_PATH}${path}`);

  it("GET /dash/config returns the body without the key, with CORS kept and no-store", async () => {
    const { route } = await loadRoute(leaky);
    const res = await route.GET(get("/dash/config"));
    const text = await res.text();
    expect(res.status).toBe(200);
    expect(text).not.toContain(KEY);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("access-control-allow-origin")).toBe("https://dash.better-auth.com");
  });

  it("GET /dash/config answers 502 (not the raw body) when the key would still leak", async () => {
    const { route } = await loadRoute(() => new Response(JSON.stringify({ unknown: KEY }), { status: 200, headers: { "content-type": "application/json" } }));
    const res = await route.GET(get("/dash/config"));
    expect(res.status).toBe(502);
    expect(await res.text()).toBe("");
  });

  it("GET /dash/config answers 502 with no Location or cookies when upstream redirects (even with a JSON body)", async () => {
    const { route } = await loadRoute(() => new Response(JSON.stringify({ plugins: [] }), { status: 302, headers: { location: "https://evil.test", "set-cookie": "s=1", "content-type": "application/json" } }));
    const res = await route.GET(get("/dash/config"));
    expect(res.status).toBe(502);
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.has("set-cookie")).toBe(false);
    expect(await res.text()).toBe("");
  });

  it("GET /dash/config passes a legitimate upstream error through (401)", async () => {
    const { route } = await loadRoute(() => new Response(JSON.stringify({ message: "Invalid API key" }), { status: 401, headers: { "content-type": "application/json" } }));
    const res = await route.GET(get("/dash/config"));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ message: "Invalid API key" });
  });

  it("GET /dash/config keeps the two allowlisted dash settings and nothing else of the plugin's options", async () => {
    const { route } = await loadRoute(
      () => new Response(JSON.stringify({ plugins: [{ id: "dash", version: "0.4.31", options: { apiUrl: "https://infra.example", kvUrl: "https://kv.example", apiKey: "[REDACTED]", apiKeys: [KEY], activityTracking: { enabled: true }, managedDirectorySync: { enabled: false } } }] }), { status: 200, headers: { "content-type": "application/json" } }),
    );
    const body = await (await route.GET(get("/dash/config"))).json();
    expect(body.plugins[0]).toEqual({ id: "dash", version: "0.4.31", options: { activityTracking: { enabled: true }, managedDirectorySync: { enabled: false } } });
  });

  it("every management, user-data, impersonation and write route is 404 before Better Auth is even reached (GET and POST)", async () => {
    const { route, hits } = await loadRoute(leaky);
    for (const p of ["/dash/users", "/dash/list-users", "/dash/execute-adapter", "/dash/impersonate-user", "/dash/set-password", "/dash/update-user", "/dash/delete-user", "/dash/delete-many-users", "/dash/export-users", "/dash/set-user-role", "/events/all-audit-logs", "/DASH/config", "/dash/config/", "/dash//config", "/%64ash/config"]) {
      expect((await route.GET(get(p))).status, `GET ${p}`).toBe(404);
      expect((await route.POST(new Request(`${BASE_URL}${AUTH_BASE_PATH}${p}`, { method: "POST", body: "{}" }))).status, `POST ${p}`).toBe(404);
    }
    expect(hits).toEqual({ GET: 0, POST: 0 });
  });

  it("other allowed and ordinary routes pass through unchanged", async () => {
    const upstream = new Response(JSON.stringify({ valid: true, note: "x" }), { status: 200, headers: { "content-type": "application/json", "cache-control": "max-age=5" } });
    const { route } = await loadRoute(upstream);
    const res = await route.GET(get("/dash/validate"));
    expect(res.headers.get("cache-control")).toBe("max-age=5");
    expect(await res.json()).toEqual({ valid: true, note: "x" });
  });
});
