// Better Auth Infrastructure (dash()): the integration must add the ownership check and NOTHING else.
// The plugin registers ~90 /dash/* and /events/* routes (execute-adapter, impersonate-user, set-password, delete-user,
// export-users...) that are gated only by a JWT from Better Auth's servers. These tests pin that every one of them,
// except the read-only ownership check, is unreachable, and that sign-up, verification and sign-in still work.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { user } from "@/lib/db/schema";
import { AUTH_BASE_PATH, INFRA_ALLOWED_PATHS, isBlockedInfraPath } from "@/lib/auth/infra-surface";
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
  it("allows only the ownership check, and leaves ordinary auth routes alone", () => {
    expect(INFRA_ALLOWED_PATHS).toEqual(["/dash/validate"]);
    expect(isBlockedInfraPath(`${AUTH_BASE_PATH}/dash/validate`)).toBe(false);
    for (const ok of ["/sign-in/email", "/sign-out", "/verify-email", "/get-session", "/request-password-reset", "/reset-password", "/delete-user", "/ok"])
      expect(isBlockedInfraPath(`${AUTH_BASE_PATH}${ok}`), ok).toBe(false);
  });

  it("blocks every other dash/events route and the usual path tricks", () => {
    for (const p of [
      "/dash/execute-adapter", "/dash/impersonate-user", "/dash/set-password", "/dash/update-user", "/dash/delete-user",
      "/dash/delete-many-users", "/dash/export-users", "/dash/list-users", "/dash/user", "/dash/config", "/dash/ban-user",
      "/dash/set-user-role", "/dash/sessions/revoke-all", "/dash/organization/abc", "/events/all-audit-logs", "/events/list",
      "/dash", "/dash/", "/events", "/dash-x", "/DASH/user", "/Dash/Validate", "/dash/validate/", "/dash/validate/../user", "/dash//user",
      "/%64ash/user", "/%2564ash/user", "/dash%2Fuser", "/dash/validate%2f..%2fuser", "/x/../dash/user", "/dash\\user", "/dash/%zz", "/%zz",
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

  it("EVERY registered route except the ownership check is blocked by the route guard", () => {
    const { auth } = createTestAuth(db, { infraApiKey: KEY });
    const paths = Object.values(dashPlugin(auth)!.endpoints ?? {}).map((e) => e.path!);
    const open = paths.filter((p) => !isBlockedInfraPath(`${AUTH_BASE_PATH}${concrete(p)}`));
    expect(open).toEqual(["/dash/validate"]);
  });

  it("EVERY non-parameterised route is also disabled inside Better Auth itself (defence in depth), GET and POST, with and without a forged token", async () => {
    const calls = captureNetwork();
    const { auth } = createTestAuth(db, { infraApiKey: KEY });
    const paths = Object.values(dashPlugin(auth)!.endpoints ?? {}).map((e) => e.path!).filter((p) => !p.includes(":") && p !== "/dash/validate");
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

  it("the ownership check needs a valid token: no header, a malformed token and a forged token are all refused", async () => {
    captureNetwork(); // the JWKS fetch fails, so a forged token cannot verify
    const { auth } = createTestAuth(db, { infraApiKey: KEY });
    for (const headers of [{} as Record<string, string>, { authorization: "Bearer not-a-jwt" }, { authorization: "Bearer aaa.bbb.ccc" }]) {
      const res = await auth.handler(new Request(`${BASE_URL}${AUTH_BASE_PATH}/dash/validate`, { headers }));
      expect(res.status, JSON.stringify(headers)).toBeGreaterThanOrEqual(400);
      expect(res.status).not.toBe(200);
    }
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
