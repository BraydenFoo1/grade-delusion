// The admin account flows with Better Auth Infrastructure (dash()) switched on, exactly as in production when
// BETTER_AUTH_API_KEY is set. Network is stubbed: nothing leaves the machine, and we assert nothing sensitive tried to.
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { account, session, user } from "@/lib/db/schema";
import type { Actor } from "@/lib/platform/actor";
import { adminCreateUser, adminVerifyUserEmail } from "@/lib/services/admin-users";
import { BASE_URL, PASSWORD, createTestAuth, linkIn, tokenFromLink } from "../helpers/auth";
import { createTestDb, makeUser, resetDb, type TestDb } from "../helpers/db";

const KEY = "test-infra-api-key-0123456789abcdef";
let db: TestDb;
let close: () => Promise<void>;
let admin: Actor;
let t: ReturnType<typeof createTestAuth>;
let outbound: string[];

beforeAll(async () => ({ db, close } = await createTestDb()));
afterAll(async () => close());
afterEach(() => vi.unstubAllGlobals());
beforeEach(async () => {
  await resetDb(db);
  outbound = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : null;
      outbound.push(`${String(req?.url ?? input)} ${String(init?.body ?? (req ? await req.clone().text() : ""))}`);
      return new Response("{}", { status: 503, headers: { "content-type": "application/json" } });
    }),
  );
  t = createTestAuth(db, { infraApiKey: KEY });
  admin = await makeUser(db, { name: "Admin", role: "admin" });
});

const byEmail = async (email: string) => (await db.select().from(user).where(eq(user.email, email)))[0];
const post = (path: string, body: unknown) =>
  t.auth.handler(new Request(`${BASE_URL}/api/auth${path}`, { method: "POST", headers: { "content-type": "application/json", origin: BASE_URL }, body: JSON.stringify(body) }));

describe("with dash() enabled", () => {
  it("the plugin is really installed", () => {
    expect((t.auth.options.plugins as { id: string }[]).some((p) => p.id === "dash")).toBe(true);
  });

  it("admin creation with bypass: verified, user role, can sign in", async () => {
    await adminCreateUser(db, t.auth, admin, { email: "a@example.test", name: "Alpha", password: PASSWORD, bypassEmailVerification: true, confirmEmail: "a@example.test" });
    const r = await byEmail("a@example.test");
    expect(r).toMatchObject({ emailVerified: true, role: "user", mustChangePassword: true });
    expect(t.mails).toHaveLength(0);
    expect((await t.auth.api.signInEmail({ body: { email: "a@example.test", password: PASSWORD }, asResponse: true })).status).toBe(200);
  });

  it("admin creation without bypass: verification mail, blocked until verified", async () => {
    await adminCreateUser(db, t.auth, admin, { email: "b@example.test", name: "Bravo", password: PASSWORD, bypassEmailVerification: false });
    expect(t.mails).toHaveLength(1);
    expect((await t.auth.api.signInEmail({ body: { email: "b@example.test", password: PASSWORD }, asResponse: true })).status).toBe(403);
    await t.auth.api.verifyEmail({ query: { token: tokenFromLink(linkIn(t.mails[0])) } });
    expect((await byEmail("b@example.test")).emailVerified).toBe(true);
  });

  it("manual verification then sign-in", async () => {
    await adminCreateUser(db, t.auth, admin, { email: "c@example.test", name: "Charlie", password: PASSWORD, bypassEmailVerification: false });
    const r = await byEmail("c@example.test");
    await adminVerifyUserEmail(db, admin, { userId: r.id, expectedEmail: "c@example.test", reason: "member_confirmed_directly", confirm: true });
    expect((await t.auth.api.signInEmail({ body: { email: "c@example.test", password: PASSWORD }, asResponse: true })).status).toBe(200);
  });

  it("public sign-up cannot set emailVerified, role or mustChangePassword", async () => {
    for (const extra of [{ emailVerified: true }, { role: "admin" }, { mustChangePassword: false }, { temporaryPasswordExpiresAt: "2999-01-01" }]) {
      await t.auth.api.signUpEmail({ body: { name: "Sneaky", email: "s@example.test", password: PASSWORD, ...extra } as never }).catch(() => undefined);
      const r = await byEmail("s@example.test");
      if (r) {
        expect(r).toMatchObject({ emailVerified: false, role: "user", mustChangePassword: false, temporaryPasswordExpiresAt: null });
        await db.delete(user).where(eq(user.id, r.id));
      }
    }
  });

  it("disabled auth routes stay unreachable over HTTP", async () => {
    for (const [path, body] of [
      ["/admin/create-user", { email: "h@example.test", password: PASSWORD, name: "Http", role: "admin", data: { emailVerified: true } }],
      ["/admin/set-role", { userId: admin.id, role: "user" }],
      ["/admin/set-user-password", { userId: admin.id, newPassword: PASSWORD }],
      ["/admin/update-user", { userId: admin.id, data: { emailVerified: true } }],
      ["/sign-up/email", { name: "Http", email: "h@example.test", password: PASSWORD }],
      ["/update-user", { name: "x" }],
    ] as const) {
      expect((await post(path, body)).status, path).toBe(404);
    }
    expect(await byEmail("h@example.test")).toBeUndefined();
  });

  it("no outbound request carries the password, its hash or a session token (e-mail egress is recorded, see docs)", async () => {
    await adminCreateUser(db, t.auth, admin, { email: "o@example.test", name: "Oscar", password: "super secret value 123", bypassEmailVerification: true, confirmEmail: "o@example.test" });
    await t.auth.api.signInEmail({ body: { email: "o@example.test", password: "super secret value 123" }, asResponse: true });
    await new Promise((r) => setTimeout(r, 200)); // dash() tracks events in the background
    const r = await byEmail("o@example.test");
    const [acct] = await db.select().from(account).where(eq(account.userId, r.id));
    const tokens = (await db.select().from(session)).map((x) => x.token);
    const all = outbound.join("\n");
    expect(all).not.toContain("super secret value 123");
    expect(all).not.toContain(acct.password!);
    for (const tok of tokens) expect(all).not.toContain(tok);
    // KNOWN, pre-existing dash() behaviour (also recorded by infra-dash.test.ts): user_created / account_linked events
    // send the user's id, e-mail and display name to dash.better-auth.com. Pinned here so a change is noticed.
    expect(all.includes("o@example.test")).toBe(true);
  });
});
