// The two public sign-up server actions and the completion page, as the browser reaches them (CAPTCHA, throttles, a different
// device for each step, a scanner fetching the page). Mocked: the request headers (so "device A" and "device B" differ), the
// database handle, the auth instance and the mailer (captured). Not mocked: every service and every rule.
import { eq, like } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { account, session, user, verification } from "@/lib/db/schema";
import { BASE_URL, createTestAuth } from "../helpers/auth";
import { completionTokenIn } from "../helpers/signup";
import { createTestDb, resetDb, type TestDb } from "../helpers/db";

let db: TestDb;
let close: () => Promise<void>;
let t: ReturnType<typeof createTestAuth>;
let device = { ip: "203.0.113.9", ua: "Phone Mail App" };

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-forwarded-for": device.ip, "user-agent": device.ua }),
  cookies: async () => ({ get: () => undefined, set: () => undefined }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/db/client", () => ({ getDb: async () => db }));
vi.mock("@/lib/auth", () => ({ getAuth: async () => t.auth }));
vi.mock("@/lib/email/send", () => ({ sendMailInBackground: async (m: never) => void t.mails.push(m) }));

const { signUpAction, completeSignUpAction, rejectSignUpAction } = await import("@/app/actions/account");
const { default: CompleteSignUpPage } = await import("@/app/(platform)/(private)/complete-sign-up/page");

const GOOD = { success: true, hostname: "localhost", challenge_ts: new Date().toISOString() };
let n = 0;
const captchaOk = () => vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(GOOD), { status: 200 })));
const form = (over: Record<string, unknown> = {}) => ({ name: "Mei Ling", email: "mei@example.test", website: "", captchaToken: `tok-${++n}`, ...over });
const OWNER_PASSWORD = "the owner's chosen passphrase 6";
const complete = (token: string, over: Record<string, unknown> = {}) => completeSignUpAction({ token, name: "Mei Ling", password: OWNER_PASSWORD, confirmPassword: OWNER_PASSWORD, createdByMe: true, ageConfirmed: true, termsAccepted: true, ...over });
const userRow = async (email = "mei@example.test") => (await db.select().from(user).where(eq(user.email, email)))[0];
const links = async () => db.select().from(verification).where(like(verification.identifier, "complete-signup:%"));
const lastToken = (email = "mei@example.test") => completionTokenIn(t.mails.findLast((m) => m.to === email && /finish creating/i.test(m.subject))!);

beforeAll(async () => ({ db, close } = await createTestDb()));
afterAll(async () => close());
beforeEach(async () => {
  await resetDb(db);
  t = createTestAuth(db, { requireSignUpProof: true }); // the production setting
  device = { ip: "203.0.113.9", ua: "Phone Mail App" };
  vi.stubEnv("RECAPTCHA_SECRET_KEY", "test-only-secret");
  vi.stubEnv("RECAPTCHA_SITE_KEY", "test-only-site");
  vi.stubEnv("BETTER_AUTH_URL", BASE_URL);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  captchaOk();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("cross-device: the link is not tied to the browser, network or device that registered", () => {
  it("register on a laptop, finish on a phone on another network: it just works, and only the device that finished is signed in", async () => {
    device = { ip: "198.51.100.20", ua: "Laptop Browser" };
    expect((await signUpAction(form())).ok).toBe(true);
    const token = lastToken();
    device = { ip: "192.0.2.77", ua: "Phone Mail App In-App Browser" }; // a different network, device and browser
    const res = await complete(token);
    expect(res.ok).toBe(true);
    expect(await userRow()).toMatchObject({ emailVerified: true });
    const sessions = await db.select().from(session);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({ userId: (await userRow()).id, userAgent: device.ua }); // the owner's phone, not the laptop
    expect(JSON.stringify(res)).not.toMatch(/token|session|cookie|example\.test/i);
  });

  it("the same link, opened first by a scanner on a third network, still completes later for the real owner", async () => {
    expect((await signUpAction(form())).ok).toBe(true);
    const token = lastToken();
    device = { ip: "192.0.2.200", ua: "MailScanner/9.1 SafeLinks" };
    for (let i = 0; i < 3; i++) await CompleteSignUpPage({ searchParams: Promise.resolve({ token }) }); // the scanner GETs the page repeatedly
    expect(await userRow()).toMatchObject({ emailVerified: false, ageConfirmedAt: null, termsAcceptedAt: null });
    device = { ip: "203.0.113.50", ua: "Owner Phone" };
    expect((await complete(token)).ok).toBe(true);
  });
});

describe("scanners and previews: fetching the completion page is a pure read", () => {
  it("rendering the page (a GET) consumes nothing, verifies nothing, creates no credential or session, for valid and junk tokens alike", async () => {
    await signUpAction(form());
    const token = lastToken();
    const before = { u: await userRow(), l: await links() };
    for (const raw of [token, token, "junk", "", undefined, ["a", "b"]]) {
      const el = await CompleteSignUpPage({ searchParams: Promise.resolve({ token: raw as string | undefined }) });
      expect(el).toBeTruthy(); // always renders (a form, or the "can't use this link" notice): never throws, never redirects
    }
    expect(await userRow()).toEqual(before.u);
    expect(await links()).toEqual(before.l);
    expect(await db.select().from(account)).toHaveLength(0);
    expect(await db.select().from(session)).toHaveLength(0);
    expect((await complete(token)).ok).toBe(true); // still good
  });

  it("the page carries the secret safely: no Referer leak, not indexable", async () => {
    const { metadata } = await import("@/app/(platform)/(private)/complete-sign-up/page");
    expect(metadata.referrer).toBe("no-referrer");
    expect(metadata.robots).toMatchObject({ index: false, follow: false });
  });
});

describe("what a caller can learn: nothing (no account enumeration)", () => {
  it("a new address, a pending address and an already-registered address all get the identical response", async () => {
    const fresh = await signUpAction(form({ email: "new@example.test" }));
    const pendingAgain = await signUpAction(form({ email: "new@example.test" }));
    await signUpAction(form({ email: "taken@example.test" }));
    await complete(lastToken("taken@example.test"), { name: "Mei Ling" });
    const existing = await signUpAction(form({ email: "taken@example.test" }));
    expect(fresh).toEqual({ ok: true, data: undefined });
    expect(pendingAgain).toEqual(fresh);
    expect(existing).toEqual(fresh);
  });
});

describe("completeSignUpAction at the boundary", () => {
  it("refuses a bad link with one neutral message and no detail", async () => {
    const res = await complete("x".repeat(43));
    expect(res).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(JSON.stringify(res)).not.toMatch(/sql|stack|pending|account/i);
  });

  it("is throttled per network, so a flood of attempts is stopped", async () => {
    const results = [];
    for (let i = 0; i < 24; i++) results.push(await complete(`${"y".repeat(42)}${i % 10}`));
    expect(results.slice(0, 20).every((r) => !r.ok && r.error.code === "NOT_FOUND")).toBe(true);
    expect(results.slice(20).every((r) => !r.ok && r.error.code === "RATE_LIMITED")).toBe(true);
  });

  it("returns only whether they are signed in: no id, address, session or token", async () => {
    await signUpAction(form());
    const res = await complete(lastToken());
    expect(res).toEqual({ ok: true, data: { signedIn: true } });
  });

  it("the password is stored only as a hash and never logged, returned or e-mailed", async () => {
    const spies = (["log", "info", "warn", "error"] as const).map((k) => vi.spyOn(console, k).mockImplementation(() => undefined));
    await signUpAction(form());
    const mismatch = await complete(lastToken(), { confirmPassword: "something else entirely 1" });
    expect(mismatch).toMatchObject({ ok: false, error: { code: "VALIDATION", fieldErrors: { confirmPassword: expect.any(String) } } });
    const res = await complete(lastToken());
    const [cred] = await db.select().from(account);
    expect(await (await t.auth.$context).password.verify({ hash: cred.password!, password: OWNER_PASSWORD })).toBe(true);
    const everything = JSON.stringify([mismatch, res, t.mails, spies.map((s) => s.mock.calls), await db.select().from(account), await db.select().from(user), await db.select().from(verification)]);
    expect(everything).not.toContain(OWNER_PASSWORD);
  });

  it("a refused, replayed, expired or rejected link signs nobody in", async () => {
    await signUpAction(form());
    const used = lastToken();
    expect((await complete(used, { ageConfirmed: false })).ok).toBe(false);
    expect(await db.select().from(session)).toHaveLength(0);
    await complete(used);
    expect(await complete(used, { password: "an attacker replays it 1", confirmPassword: "an attacker replays it 1" })).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(await complete(used)).toMatchObject({ ok: false }); // not even with the right password
    expect(await db.select().from(session)).toHaveLength(1);

    await signUpAction(form({ email: "expired@example.test" }));
    await db.update(verification).set({ expiresAt: new Date(Date.now() - 1000) });
    expect(await complete(lastToken("expired@example.test"))).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    await signUpAction(form({ email: "rejected@example.test" }));
    await rejectSignUpAction({ token: lastToken("rejected@example.test") });
    expect(await complete(lastToken("rejected@example.test"))).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(await db.select().from(session)).toHaveLength(1);
  });

  it("if the automatic sign-in fails, the account is still finished and they are told to sign in", async () => {
    await signUpAction(form());
    vi.spyOn(t.auth.api, "signInEmail").mockRejectedValueOnce(new Error("database hiccup"));
    expect(await complete(lastToken())).toEqual({ ok: true, data: { signedIn: false } });
    expect(await userRow()).toMatchObject({ emailVerified: true });
    expect(await db.select().from(account)).toHaveLength(1);
  });

  it("a suspended address is not signed in", async () => {
    await signUpAction(form());
    await db.update(user).set({ banned: true });
    expect(await complete(lastToken())).toEqual({ ok: true, data: { signedIn: false } });
    expect(await db.select().from(session)).toHaveLength(0);
  });
});

describe("rejectSignUpAction at the boundary", () => {
  it("cancels the registration from another device, says nothing about it, and the link is dead afterwards", async () => {
    await signUpAction(form());
    const token = lastToken();
    device = { ip: "192.0.2.88", ua: "Owner Phone" };
    expect(await rejectSignUpAction({ token })).toEqual({ ok: true, data: undefined });
    expect(await userRow()).toBeUndefined();
    expect(await complete(token)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  });

  it("rejecting and finishing share one per-network throttle", async () => {
    for (let i = 0; i < 20; i++) await (i % 2 ? complete(`${"z".repeat(42)}${i % 10}`) : rejectSignUpAction({ token: `${"z".repeat(42)}${i % 10}` }));
    expect(await rejectSignUpAction({ token: "q".repeat(43) })).toMatchObject({ ok: false, error: { code: "RATE_LIMITED" } });
  });
});
