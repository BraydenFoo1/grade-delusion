import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { account, user } from "@/lib/db/schema";
import { adminCreateUser } from "@/lib/services/admin-users";
import { PASSWORD, createTestAuth } from "../helpers/auth";
import { createTestDb, makeUser, resetDb, type TestDb } from "../helpers/db";

let db: TestDb;
let close: () => Promise<void>;
let t: ReturnType<typeof createTestAuth>;

vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "203.0.113.9" }), cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/db/client", () => ({ getDb: async () => db }));
vi.mock("@/lib/auth", () => ({ getAuth: async () => t.auth }));
vi.mock("@/lib/email/send", () => ({ sendMailInBackground: async (m: never) => void t.mails.push(m) })); // the action's own mailer: capture instead of writing to the dev outbox

const { signUpAction } = await import("@/app/actions/account");

const form = (over: Record<string, unknown> = {}) => ({
  name: "Mei Ling",
  email: "mei@example.test",
  website: "",
  captchaToken: "good-token",
  ...over,
});
const googleSays = (body: unknown, status = 200) => {
  const f = vi.fn(async () => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal("fetch", f);
  return f;
};
const GOOD = { success: true, hostname: "localhost", challenge_ts: new Date().toISOString() };
const created = async (email = "mei@example.test") => (await db.select().from(user).where(eq(user.email, email))).length;

beforeAll(async () => ({ db, close } = await createTestDb()));
afterAll(async () => close());
beforeEach(async () => {
  await resetDb(db);
  t = createTestAuth(db, { requireSignUpProof: true }); // the production setting
  vi.stubEnv("RECAPTCHA_SECRET_KEY", "test-only-secret");
  vi.stubEnv("RECAPTCHA_SITE_KEY", "test-only-site");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("signUpAction + reCAPTCHA", () => {
  it("creates the account when Google confirms the token", async () => {
    googleSays(GOOD);
    expect(await signUpAction(form())).toEqual({ ok: true, data: undefined });
    expect(await created()).toBe(1);
    expect(t.mails.some((m) => /finish creating/i.test(m.subject))).toBe(true); // the completion link is e-mailed (no password exists yet)
  });

  it("refuses a direct call with no token (nothing created, Google not asked)", async () => {
    const f = googleSays(GOOD);
    for (const [i, captchaToken] of [undefined, "", null, 7].entries()) {
      const res = await signUpAction(form({ captchaToken, email: `m${i}@example.test` }));
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error.fieldErrors?.captcha).toBeTruthy();
    }
    expect(await created()).toBe(0);
    expect(f).not.toHaveBeenCalled();
  });

  it("refuses an invalid token", async () => {
    googleSays({ success: false, "error-codes": ["invalid-input-response"] });
    const res = await signUpAction(form());
    expect(res).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    expect(await created()).toBe(0);
  });

  it("refuses an expired token", async () => {
    googleSays({ success: false, "error-codes": ["timeout-or-duplicate"] });
    const res = await signUpAction(form());
    expect(res).toMatchObject({ ok: false, error: { message: expect.stringMatching(/expired/i) } });
    expect(await created()).toBe(0);
  });

  it("fails closed when Google is down, and on a network timeout", async () => {
    googleSays({}, 503);
    expect(await signUpAction(form({ captchaToken: "t1" }))).toMatchObject({ ok: false, error: { code: "UNAVAILABLE" } });
    vi.stubGlobal("fetch", vi.fn(async () => { throw new DOMException("timed out", "TimeoutError"); }));
    expect(await signUpAction(form({ captchaToken: "t2" }))).toMatchObject({ ok: false, error: { code: "UNAVAILABLE" } });
    expect(await created()).toBe(0);
  });

  it("does not leak Google's response or the secret to the caller", async () => {
    googleSays({ success: false, "error-codes": ["invalid-input-secret"], secretHint: "leak-me" });
    const res = JSON.stringify(await signUpAction(form()));
    expect(res).not.toContain("invalid-input-secret");
    expect(res).not.toContain("leak-me");
    expect(res).not.toContain("test-only-secret");
  });

  it("a token cannot be reused for a second registration", async () => {
    const f = googleSays(GOOD);
    expect((await signUpAction(form({ email: "a@example.test", captchaToken: "one-shot" }))).ok).toBe(true);
    const again = await signUpAction(form({ email: "b@example.test", captchaToken: "one-shot" }));
    expect(again.ok).toBe(false);
    expect(await created("b@example.test")).toBe(0);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("asks for no password and no consent: a password or declarations sent anyway are ignored and never stored", async () => {
    googleSays(GOOD);
    const res = await signUpAction(form({ password: PASSWORD, ageConfirmed: true, termsAccepted: true }));
    expect(res.ok).toBe(true);
    const [u] = await db.select().from(user).where(eq(user.email, "mei@example.test"));
    expect(u).toMatchObject({ emailVerified: false, ageConfirmedAt: null, termsAcceptedAt: null });
    expect(await db.select().from(account).where(eq(account.userId, u.id))).toHaveLength(0); // no credential, so no password of any kind
  });

  it("refuses a malformed address or a bad display name before spending the token", async () => {
    const f = googleSays(GOOD);
    expect(await signUpAction(form({ email: "not-an-email" }))).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    expect(await signUpAction(form({ name: "sam@example.com" }))).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
    expect(await created()).toBe(0);
    expect(f).not.toHaveBeenCalled();
  });

  it("still enforces the per-address sign-up rate limit", async () => {
    googleSays(GOOD);
    const results = [];
    for (let i = 0; i < 4; i++) results.push(await signUpAction(form({ captchaToken: `rl-${i}` })));
    expect(results.slice(0, 3).every((r) => r.ok)).toBe(true);
    expect(results[3]).toMatchObject({ ok: false, error: { code: "RATE_LIMITED" } });
  });

  it("keeps the honeypot silent: pretends success, creates nothing, spends no token", async () => {
    const f = googleSays(GOOD);
    expect((await signUpAction(form({ website: "http://spam.example" }))).ok).toBe(true);
    expect(await created()).toBe(0);
    expect(f).not.toHaveBeenCalled();
  });
});

describe("the account-creation service itself (not just the form)", () => {
  it("Better Auth's signUpEmail refuses any caller outside the verified path", async () => {
    const err = await t.auth.api.signUpEmail({ body: { name: "Direct Bot", email: "bot@example.test", password: PASSWORD } }).then(() => null, (e) => e);
    expect(err?.statusCode ?? err?.status).toBeTruthy();
    expect(err?.body?.code).toBe("CAPTCHA_REQUIRED");
    expect(await created("bot@example.test")).toBe(0);
  });

  it("a forged header or body field cannot open the gate", async () => {
    const err = await t.auth.api
      .signUpEmail({
        body: { name: "Direct Bot", email: "bot@example.test", password: PASSWORD, captchaToken: "x" } as never,
        headers: new Headers({ "x-captcha-verified": "1", "x-gd-signup-proof": "1" }),
      })
      .then(() => null, (e) => e);
    expect(err?.body?.code).toBe("CAPTCHA_REQUIRED");
    expect(await created("bot@example.test")).toBe(0);
  });
});

describe("admin-created accounts are unaffected", () => {
  it("admin createUser works with the sign-up gate on and no CAPTCHA configured", async () => {
    vi.stubEnv("RECAPTCHA_SECRET_KEY", "");
    vi.stubEnv("RECAPTCHA_SITE_KEY", "");
    const admin = await makeUser(db, { role: "admin", email: "admin@example.test" });
    const f = googleSays(GOOD);
    await adminCreateUser(db as never, t.auth, admin, {
      email: "made@example.test",
      name: "Made Person",
      password: "a temporary password 1",
      bypassEmailVerification: true,
      confirmEmail: "made@example.test",
    });
    expect(await created("made@example.test")).toBe(1);
    expect(f).not.toHaveBeenCalled();
  });
});
