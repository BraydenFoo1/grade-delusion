// AUTH-1 (pre-account-takeover), Option B: public sign-up creates a PENDING account with no credential; only the owner of the
// mailbox, holding a single-use e-mailed link, can give it a password, confirm 13+ / Terms and verify it. Opening the link
// changes nothing, so scanners and previews are harmless. These tests run against the real Better Auth instance and the
// real services (nothing is mocked; e-mail is captured).
import { eq, like, sql } from "drizzle-orm";
import { createEmailVerificationToken } from "better-auth/api";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { account, auditLog, session, user, verification } from "@/lib/db/schema";
import { actorFromSessionUser, type Actor } from "@/lib/platform/actor";
import { AppError } from "@/lib/platform/errors";
import { adminCreateUser, adminVerifyUserEmail } from "@/lib/services/admin-users";
import { pruneExpired } from "@/lib/services/maintenance";
import { COMPLETION_TTL_MS, LINK_UNUSABLE, completeSignUp, isPendingSignUp, issueCompletionToken, peekCompletionLink, rejectSignUp } from "@/lib/services/signup";
import { signUpInput } from "@/lib/platform/validation";
import { legal } from "@/lib/site";
import { BASE_URL, PASSWORD, cookieFrom, createTestAuth, linkIn, tokenFromLink } from "../helpers/auth";
import { createTestDb, makeUser, resetDb, type TestDb } from "../helpers/db";
import { completionMailTo, completionTokenIn, registerMember, startMember } from "../helpers/signup";

let db: TestDb;
let close: () => Promise<void>;
let t: ReturnType<typeof createTestAuth>;
const EMAIL = "mei@example.test";
const CHOSEN = "the owner's own passphrase 9";

beforeAll(async () => ({ db, close } = await createTestDb()));
afterAll(async () => close());
beforeEach(async () => {
  await resetDb(db);
  t = createTestAuth(db);
});

const row = async (email = EMAIL) => (await db.select().from(user).where(eq(user.email, email)))[0];
const credentials = async (userId: string) => db.select().from(account).where(eq(account.userId, userId));
const sessions = async () => db.select().from(session);
const completionRows = async () => db.select().from(verification).where(like(verification.identifier, "complete-signup:%"));
const start = (email = EMAIL, name = "Mei Ling") => startMember(t, db, { email, name });
const tokenFor = async (email = EMAIL) => completionTokenIn(completionMailTo(t, email)!);
const finish = (token: string, over: Record<string, unknown> = {}) =>
  completeSignUp(db as never, t.auth, { token, name: "Mei Ling", password: CHOSEN, confirmPassword: "password" in over ? over.password : CHOSEN, createdByMe: true, ageConfirmed: true, termsAccepted: true, ...over });
const reject = (token: unknown) => rejectSignUp(db as never, { token });
const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return "OK";
  } catch (e) {
    return e instanceof AppError ? e.code : `OTHER:${(e as Error).message}`;
  }
};
const post = (path: string, body: unknown) =>
  t.auth.handler(new Request(`${BASE_URL}/api/auth${path}`, { method: "POST", headers: { "content-type": "application/json", origin: BASE_URL }, body: JSON.stringify(body) }));
const get = (path: string) => t.auth.handler(new Request(`${BASE_URL}/api/auth${path}`, { headers: { origin: BASE_URL } }));
const signIn = (email = EMAIL, password = CHOSEN) => t.auth.api.signInEmail({ body: { email, password }, asResponse: true }) as Promise<Response>;

describe("public sign-up creates a PENDING account: nobody holds a password for it", () => {
  it("a user row with no credential, unverified, with no consent recorded, no session, and one e-mail", async () => {
    await start();
    const u = await row();
    expect(u).toMatchObject({ name: "Mei Ling", emailVerified: false, role: "user", banned: false, mustChangePassword: false, ageConfirmedAt: null, termsAcceptedAt: null });
    expect(await credentials(u.id)).toHaveLength(0); // not a random password, not a placeholder: no credential row at all
    expect(await sessions()).toHaveLength(0);
    expect(await isPendingSignUp(db as never, u.id)).toBe(true);
    expect(t.mails).toHaveLength(1);
    expect(t.mails[0]).toMatchObject({ to: EMAIL, subject: expect.stringMatching(/finish creating/i) });
  });

  it("the link points at OUR page (not a Better Auth route) and carries a 256-bit token; the e-mail does not use the typed display name", async () => {
    await start(EMAIL, "Totally Legit Support Team");
    const link = linkIn(t.mails[0]);
    expect(link).toMatch(new RegExp(`^${BASE_URL}/complete-sign-up\\?token=[A-Za-z0-9_-]{43}$`));
    expect(t.mails[0].text).not.toContain("Legit");
    expect(t.mails[0].html).not.toContain("Legit");
  });

  it("the token is stored only as a hash, under its own purpose-bound identifier, and expires after 24 hours", async () => {
    await start();
    const token = await tokenFor();
    const rows = await completionRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].identifier).toMatch(/^complete-signup:[0-9a-f]{64}$/);
    expect(JSON.stringify(await db.select().from(verification))).not.toContain(token); // the plain token is nowhere in the database
    expect(rows[0].value).toBe((await row()).id);
    const ttl = rows[0].expiresAt.getTime() - Date.now();
    expect(ttl).toBeGreaterThan(COMPLETION_TTL_MS - 60_000);
    expect(ttl).toBeLessThanOrEqual(COMPLETION_TTL_MS);
  });

  it("signing in to a pending account fails exactly like an unknown account: no session, no e-mail, no hint", async () => {
    await start();
    const mails = t.mails.length;
    const wrong = await signIn(EMAIL, "anything at all 123");
    const unknown = await signIn("nobody@example.test", "anything at all 123");
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(await wrong.json()).toEqual(await unknown.json());
    expect(await sessions()).toHaveLength(0);
    expect(t.mails.length).toBe(mails);
  });

  it("e-mail addresses are lower-cased and case variants are the same address", async () => {
    await start("MEI@Example.TEST");
    expect((await row()).email).toBe(EMAIL);
    await start("Mei@EXAMPLE.test");
    expect(await db.select().from(user)).toHaveLength(1);
  });

  it("Better Auth's own sign-up route stays closed over HTTP", async () => {
    expect((await post("/sign-up/email", { name: "Direct", email: "d@example.test", password: PASSWORD })).status).toBe(404);
    expect(await db.select().from(user)).toHaveLength(0);
  });
});

describe("opening the link changes nothing (e-mail scanners, link previews, a curious click)", () => {
  it("peeking any number of times consumes nothing and verifies nothing", async () => {
    await start();
    const token = await tokenFor();
    const before = { user: await row(), links: await completionRows() };
    for (let i = 0; i < 5; i++) expect(await peekCompletionLink(db as never, token)).toEqual({ name: "Mei Ling" });
    expect(await row()).toEqual(before.user);
    expect(await completionRows()).toEqual(before.links);
    expect(await credentials(before.user.id)).toHaveLength(0);
    expect(await sessions()).toHaveLength(0);
    await finish(token); // and the link still works afterwards
    expect((await row()).emailVerified).toBe(true);
  });

  it("the token is useless on every Better Auth GET/POST that a scanner or attacker could try, and nothing changes", async () => {
    await start();
    const token = await tokenFor();
    const u = await row();
    const attempts: Response[] = [
      await get(`/verify-email?token=${token}&callbackURL=/sign-in`),
      await get(`/reset-password/${token}?callbackURL=/reset-password`),
      await post("/reset-password", { token, newPassword: "a scanner chose this 1" }),
      await post("/verify-email", { token }),
    ];
    for (const res of attempts) expect(res.status === 200 && !(res.headers.get("location") ?? "").includes("error")).toBe(false);
    expect((await post("/reset-password", { token, newPassword: "a scanner chose this 1" })).status).toBe(400);
    expect(await row()).toEqual(u);
    expect(await credentials(u.id)).toHaveLength(0);
    expect(await sessions()).toHaveLength(0);
    expect(await completionRows()).toHaveLength(1); // not consumed
    expect(await codeOf(finish(token))).toBe("OK"); // the real owner can still finish
  });

  it("a reset token never completes a pending account, and a completion token is not a reset token", async () => {
    await start();
    const mailsBefore = t.mails.length;
    await t.auth.api.requestPasswordReset({ body: { email: EMAIL, redirectTo: "/reset-password" } }); // "Forgot password" on a pending account
    // Better Auth minted a reset token row, but no reset e-mail was sent: the owner got the completion link instead
    const resetRows = await db.select().from(verification).where(like(verification.identifier, "reset-password:%"));
    expect(resetRows).toHaveLength(1);
    const sent = t.mails.slice(mailsBefore);
    expect(sent).toHaveLength(1);
    expect(sent[0].subject).toMatch(/finish creating/i);
    // even if that token leaked, it can't give the account a password
    const resetToken = resetRows[0].identifier.slice("reset-password:".length);
    const res = await post("/reset-password", { token: resetToken, newPassword: "leaked reset token pass 1" });
    expect(res.status).toBe(400);
    expect((await credentials((await row()).id))).toHaveLength(0);
    expect((await row()).emailVerified).toBe(false);
  });
});

describe("completing: only the mailbox owner, with consent, and no automatic sign-in", () => {
  it("sets the password, verifies the address, records consent and the policy version, consumes the link, and signs nobody in", async () => {
    await start();
    const token = await tokenFor();
    const started = Date.now();
    const { id } = await finish(token, { name: "Mei L." }); // the owner may correct the display name
    const u = await row();
    expect(u).toMatchObject({ id, name: "Mei L.", emailVerified: true, role: "user", banned: false, mustChangePassword: false });
    expect(u.ageConfirmedAt!.getTime()).toBeGreaterThanOrEqual(started - 1000);
    expect(u.termsAcceptedAt!.getTime()).toBeGreaterThanOrEqual(started - 1000);
    const [cred] = await credentials(id);
    expect(cred).toMatchObject({ providerId: "credential" });
    expect(cred.password).toBeTruthy();
    expect(cred.password).not.toContain(CHOSEN); // hashed
    expect(await completionRows()).toHaveLength(0); // single-use: gone
    expect(await sessions()).toHaveLength(0); // NOT signed in
    const [audit] = await db.select().from(auditLog).where(eq(auditLog.action, "account.signup_completed"));
    expect(audit).toMatchObject({ targetType: "user", targetId: id, actorId: null });
    expect(audit.details).toEqual({ via: "signup-link", ageConfirmed: true, termsVersion: legal.version, privacyVersion: legal.version });
    expect(JSON.stringify(audit)).not.toContain(EMAIL); // no personal data in the audit trail
    // signing in is a separate, deliberate step, with the password the owner chose
    expect((await signIn(EMAIL, CHOSEN)).status).toBe(200);
    expect((await signIn(EMAIL, "not the passphrase 12")).status).toBe(401);
  });

  it("the audit row (and so the accepted wording) is append-only", async () => {
    await registerMember(t, db);
    const [audit] = await db.select().from(auditLog).where(eq(auditLog.action, "account.signup_completed"));
    await expect(db.execute(sql`update audit_log set details = '{}'::jsonb where id = ${audit.id}`)).rejects.toThrow();
    await expect(db.execute(sql`delete from audit_log where id = ${audit.id}`)).rejects.toThrow();
  });

  it("policy version constant agrees with the 'last updated' date shown on the Terms and Privacy pages", () => {
    const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
    const [d, m, y] = legal.lastUpdated.split(" ");
    expect(legal.version).toBe(`${y}-${String(months.indexOf(m) + 1).padStart(2, "0")}-${d.padStart(2, "0")}`);
  });

  it("consent must be given EXPLICITLY by the owner: missing or false confirmations are refused, and the link survives", async () => {
    await start();
    const token = await tokenFor();
    const before = await row();
    for (const bad of [
      { createdByMe: false },
      { createdByMe: undefined },
      { ageConfirmed: false },
      { ageConfirmed: undefined },
      { ageConfirmed: "true" },
      { ageConfirmed: 1 },
      { termsAccepted: false },
      { termsAccepted: undefined },
      { termsAccepted: "on" },
      { ageConfirmed: false, termsAccepted: false },
    ]) {
      expect(await codeOf(finish(token, bad)), JSON.stringify(bad)).toBe("VALIDATION");
    }
    expect(await row()).toEqual(before); // nothing recorded, nothing verified
    expect(await credentials(before.id)).toHaveLength(0);
    expect(await completionRows()).toHaveLength(1); // a mistake never costs them the link
    expect(await codeOf(finish(token))).toBe("OK");
  });

  it("nothing but the listed fields is accepted (no user id, role, verification or timestamps smuggled in)", async () => {
    await start();
    const token = await tokenFor();
    const before = await row();
    for (const extra of [{ userId: "someone-else" }, { role: "admin" }, { emailVerified: true }, { ageConfirmedAt: "2001-01-01" }, { termsAcceptedAt: "2001-01-01" }, { email: "other@example.test" }]) {
      expect(await codeOf(finish(token, extra)), JSON.stringify(extra)).toBe("VALIDATION");
    }
    expect(await row()).toEqual(before);
  });

  it("both password fields are required and must match; the refusal names the field, never echoes a password, and keeps the link", async () => {
    await start();
    const token = await tokenFor();
    const before = await row();
    const cases: [Record<string, unknown>, string, RegExp][] = [
      [{ password: undefined, confirmPassword: CHOSEN }, "password", /choose a password/i],
      [{ password: "", confirmPassword: "" }, "password", /at least 10/i],
      [{ confirmPassword: undefined }, "confirmPassword", /again/i],
      [{ confirmPassword: "" }, "confirmPassword", /again/i],
      [{ confirmPassword: `${CHOSEN}x` }, "confirmPassword", /don't match/i],
      [{ confirmPassword: CHOSEN.toUpperCase() }, "confirmPassword", /don't match/i],
      [{ confirmPassword: ` ${CHOSEN}` }, "confirmPassword", /don't match/i],
      [{ password: "short", confirmPassword: "short" }, "password", /at least 10/i],
      [{ password: "x".repeat(129), confirmPassword: "x".repeat(129) }, "password", /at most 128/i],
    ];
    for (const [over, field, message] of cases) {
      const err = await finish(token, over).catch((e) => e);
      expect(err, JSON.stringify(over).slice(0, 60)).toMatchObject({ code: "VALIDATION" });
      expect(err.fieldErrors[field]).toMatch(message);
      expect(JSON.stringify([err.message, err.fieldErrors])).not.toContain(CHOSEN);
    }
    expect(await row()).toEqual(before);
    expect(await credentials(before.id)).toHaveLength(0);
    expect(await codeOf(finish(token))).toBe("OK");
  });

  it("password and display-name rules apply, and a refusal never consumes the link", async () => {
    await start();
    const token = await tokenFor();
    for (const bad of [{ password: "short" }, { password: "x".repeat(200) }, { name: "sam@example.com" }, { name: "<script>alert(1)</script>" }, { name: "x" }]) {
      expect(await codeOf(finish(token, bad)), JSON.stringify(bad).slice(0, 40)).toBe("VALIDATION");
    }
    expect((await row()).emailVerified).toBe(false);
    expect(await completionRows()).toHaveLength(1);
    expect(await codeOf(finish(token))).toBe("OK");
  });
});

describe("tokens: expiring, single-use, purpose-bound", () => {
  it("an expired link is unusable, changes nothing, and is swept by housekeeping", async () => {
    await start();
    const token = await tokenFor();
    await db.update(verification).set({ expiresAt: new Date(Date.now() - 1000) }).where(like(verification.identifier, "complete-signup:%"));
    expect(await peekCompletionLink(db as never, token)).toBeNull();
    const err = await finish(token).catch((e) => e);
    expect(err).toMatchObject({ code: "NOT_FOUND", message: LINK_UNUSABLE });
    const u = await row();
    expect(u.emailVerified).toBe(false);
    expect(await credentials(u.id)).toHaveLength(0);
    expect((await pruneExpired(db as never)).verifications).toBeGreaterThanOrEqual(1);
    expect(await completionRows()).toHaveLength(0);
  });

  it("a link works exactly once: a replay is refused and cannot change the password", async () => {
    await start();
    const token = await tokenFor();
    await finish(token);
    const hashBefore = (await credentials((await row()).id))[0].password;
    const replay = await finish(token, { password: "an attacker replays the link 1" }).catch((e) => e);
    expect(replay).toMatchObject({ code: "NOT_FOUND", message: LINK_UNUSABLE });
    expect(await credentials((await row()).id)).toHaveLength(1);
    expect((await credentials((await row()).id))[0].password).toBe(hashBefore);
    expect((await signIn(EMAIL, CHOSEN)).status).toBe(200);
    expect((await signIn(EMAIL, "an attacker replays the link 1")).status).toBe(401);
  });

  it("two simultaneous submissions of one link: exactly one account completion, one credential", async () => {
    await start();
    const token = await tokenFor();
    const results = await Promise.allSettled([finish(token, { password: "first racer passphrase 1" }), finish(token, { password: "second racer passphrase 2" })]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await credentials((await row()).id)).toHaveLength(1);
    expect(await db.select().from(auditLog).where(eq(auditLog.action, "account.signup_completed"))).toHaveLength(1);
  });

  it("junk, truncated, case-changed and foreign tokens are all refused with the same message", async () => {
    await start();
    const token = await tokenFor();
    const foreign = [
      "", "short", "x".repeat(43), token.slice(0, -1), `${token}x`, token.toUpperCase(), token.toLowerCase() === token ? token.toUpperCase() : token.toLowerCase(),
      await createEmailVerificationToken("test-secret-test-secret-test-secret-123456", EMAIL), // a Better Auth confirmation token
      "../../etc/passwd" + "a".repeat(30),
    ];
    for (const f of foreign) {
      if (f === token) continue;
      const err = await finish(f).catch((e) => e);
      expect(err, f.slice(0, 20)).toBeInstanceOf(AppError);
      expect((err as AppError).message === LINK_UNUSABLE || (err as AppError).code === "VALIDATION", f.slice(0, 20)).toBe(true);
    }
    expect((await row()).emailVerified).toBe(false);
    expect(await completionRows()).toHaveLength(1);
  });

  it("a link for one account cannot finish another, and a link for an account that is no longer pending is dead", async () => {
    await start(EMAIL);
    await start("second@example.test", "Second");
    const first = await tokenFor(EMAIL);
    await finish(first);
    expect((await row("second@example.test")).emailVerified).toBe(false); // finishing one never touches the other
    // the second account becomes verified some other way (admin manual verification): its pending link must die
    const secondToken = await tokenFor("second@example.test");
    await db.update(user).set({ emailVerified: true }).where(eq(user.email, "second@example.test"));
    expect(await peekCompletionLink(db as never, secondToken)).toBeNull();
    expect(await codeOf(finish(secondToken, { name: "Second" }))).toBe("NOT_FOUND");
    expect(await credentials((await row("second@example.test")).id)).toHaveLength(0);
  });

  it("the link is rate limited per link (attempts that get past validation count, however they fail)", async () => {
    await start();
    const token = await tokenFor();
    const codes: string[] = [];
    for (let i = 0; i < 12; i++) codes.push(await codeOf(finish(token, { name: "Admin" }))); // a reserved name: refused after the limiter
    expect(codes.slice(0, 10).every((c) => c === "VALIDATION")).toBe(true);
    expect(codes.slice(10)).toEqual(["RATE_LIMITED", "RATE_LIMITED"]);
    expect((await row()).emailVerified).toBe(false);
  });
});

describe("repeated registration cannot overwrite a pending account or plant a password", () => {
  it("registering the same address again keeps the pending details and e-mails another link; no second account", async () => {
    await start(EMAIL, "Mei Ling");
    const original = await row();
    await start(EMAIL, "Impostor Name");
    await start(EMAIL, "Another Impostor");
    expect(await db.select().from(user)).toHaveLength(1);
    expect(await row()).toEqual(original); // name, ids and timestamps untouched
    expect(await credentials(original.id)).toHaveLength(0);
    expect(t.mails.filter((m) => /finish creating/i.test(m.subject))).toHaveLength(3);
    expect(t.mails.every((m) => m.to === EMAIL)).toBe(true);
  });

  it("an attacker's repeated attempts leave the real owner's flow intact: the owner finishes, and ends up with the owner's own password and name", async () => {
    await start(EMAIL, "Attacker Chosen Name"); // the attacker registers the victim's address first
    const victimsLink = await tokenFor();
    await start(EMAIL, "Attacker Again"); // and again
    await finish(victimsLink, { name: "Real Owner", password: "the real owner's password 7" });
    expect(await row()).toMatchObject({ name: "Real Owner", emailVerified: true });
    expect((await signIn(EMAIL, "the real owner's password 7")).status).toBe(200);
    // every other link that was issued for the account died with the first completion
    for (const m of t.mails.filter((x) => /finish creating/i.test(x.subject))) {
      expect(await peekCompletionLink(db as never, completionTokenIn(m))).toBeNull();
    }
  });

  it("an address that already has a verified account gets an 'you already have an account' e-mail, nothing else", async () => {
    await registerMember(t, db);
    const mails = t.mails.length;
    const links = (await completionRows()).length;
    const before = await row();
    await start(EMAIL, "Impostor");
    expect(await row()).toEqual(before);
    expect(await completionRows()).toHaveLength(links); // no link issued
    const sent = t.mails.slice(mails);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: EMAIL, subject: expect.stringMatching(/already|tried/i) });
    expect(sent[0].text).not.toMatch(/complete-sign-up/);
  });

  it("simultaneous registrations of one address create exactly one pending account", async () => {
    await Promise.allSettled([start(), start(EMAIL, "Racer Two"), start(EMAIL, "Racer Three")]);
    expect(await db.select().from(user)).toHaveLength(1);
    expect(await credentials((await row()).id)).toHaveLength(0);
  });

  it("'Forgot password' on a pending account sends the completion link (a reset link would skip consent); on a verified account it still resets", async () => {
    await start();
    const mails = t.mails.length;
    await t.auth.api.requestPasswordReset({ body: { email: EMAIL, redirectTo: "/reset-password" } });
    expect(t.mails.slice(mails).map((m) => m.subject)).toEqual([expect.stringMatching(/finish creating/i)]);
    await finish(await tokenFor());

    // now verified: the normal reset flow, unchanged
    await signIn(EMAIL, CHOSEN);
    const before = t.mails.length;
    await t.auth.api.requestPasswordReset({ body: { email: EMAIL, redirectTo: "/reset-password" } });
    const reset = t.mails.slice(before).find((m) => /reset your/i.test(m.subject))!;
    expect(reset).toBeTruthy();
    expect((await post("/reset-password", { token: tokenFromLink(linkIn(reset)), newPassword: "a brand new passphrase 3" })).status).toBe(200);
    expect(await sessions()).toHaveLength(0); // every session revoked
    expect((await signIn(EMAIL, "a brand new passphrase 3")).status).toBe(200);
    expect((await signIn(EMAIL, CHOSEN)).status).toBe(401);
  });
});

describe("admin-created accounts, temporary passwords and manual verification are unaffected", () => {
  let admin: Actor;
  beforeEach(async () => {
    admin = await makeUser(db, { name: "Admin", role: "admin" });
  });
  const TEMP = "a temporary password 1";
  const make = (email: string, bypass: boolean) =>
    adminCreateUser(db as never, t.auth, admin, { email, name: "Made Person", password: TEMP, bypassEmailVerification: bypass, ...(bypass ? { confirmEmail: email } : {}) });

  it("they are not pending: they have a credential and a temporary password, and the completion flow refuses them", async () => {
    const { id } = await make("made@example.test", false);
    expect(await isPendingSignUp(db as never, id)).toBe(false);
    const token = await issueCompletionToken(db as never, id); // even a token minted for them is dead
    expect(await peekCompletionLink(db as never, token)).toBeNull();
    expect(await codeOf(finish(token, { name: "Made Person" }))).toBe("NOT_FOUND");
    expect(await credentials(id)).toHaveLength(1);
  });

  it("registering an admin-created address gets the 'already have an account' mail, creates no link and changes nothing", async () => {
    const { id } = await make("made@example.test", false);
    const before = await row("made@example.test");
    const mails = t.mails.length;
    await start("made@example.test", "Impostor");
    expect(await row("made@example.test")).toEqual(before);
    expect(await completionRows()).toHaveLength(0);
    expect(t.mails.slice(mails)).toHaveLength(1);
    expect(t.mails.at(-1)!.text).not.toMatch(/complete-sign-up/);
    expect(await credentials(id)).toHaveLength(1);
  });

  it("the admin's verification e-mail still verifies the account, but signs nobody in, and sends the person to sign in", async () => {
    await make("made@example.test", false);
    const mail = t.mails.find((m) => m.to === "made@example.test" && /confirm/i.test(m.subject))!;
    const link = linkIn(mail);
    expect(link).toContain("/api/auth/verify-email?token=");
    expect(decodeURIComponent(link)).toContain("callbackURL=/sign-in?notice=verified");
    expect((await signIn("made@example.test", TEMP)).status).toBe(403); // blocked until verified
    const res = await t.auth.handler(new Request(link, { headers: { origin: BASE_URL } }));
    expect(res.status).toBeLessThan(400); // 302 to the callback
    expect(res.headers.get("location")).toContain("/sign-in");
    expect((await row("made@example.test")).emailVerified).toBe(true);
    expect(await sessions()).toHaveLength(0); // no automatic sign-in
    expect(res.headers.getSetCookie().some((c) => c.includes("session_token"))).toBe(false);
    const signedIn = await signIn("made@example.test", TEMP);
    expect(signedIn.status).toBe(200); // the temporary password works, then the usual forced change applies
    expect((await row("made@example.test")).mustChangePassword).toBe(true);
  });

  it("a tampered verification token is refused; a replayed one changes nothing", async () => {
    await make("made@example.test", false);
    const token = tokenFromLink(linkIn(t.mails.find((m) => /confirm/i.test(m.subject))!));
    expect(await t.auth.api.verifyEmail({ query: { token: `${token}x` } }).then(() => "OK", () => "ERR")).toBe("ERR");
    await t.auth.api.verifyEmail({ query: { token } });
    await t.auth.api.verifyEmail({ query: { token } }); // idempotent
    expect((await row("made@example.test")).emailVerified).toBe(true);
  });

  it("with verification bypassed, and after manual verification, nothing about the new flow gets in the way", async () => {
    await make("bypass@example.test", true);
    expect((await signIn("bypass@example.test", TEMP)).status).toBe(200);
    const { id } = await make("later@example.test", false);
    await db.update(user).set({ emailVerified: true }).where(eq(user.id, id));
    expect((await signIn("later@example.test", TEMP)).status).toBe(200);
  });

  it("manually verifying a PENDING sign-up still works: the person gets in with 'Forgot password', and must still confirm 13+ / Terms themselves", async () => {
    await start("stuck@example.test", "Stuck Person");
    const pending = await row("stuck@example.test");
    await adminVerifyUserEmail(db as never, admin, { userId: pending.id, expectedEmail: "stuck@example.test", reason: "mail_not_arriving", confirm: true });
    expect(await peekCompletionLink(db as never, await tokenFor("stuck@example.test"))).toBeNull(); // no longer pending: its link is dead
    expect(await credentials(pending.id)).toHaveLength(0); // verified, but still no password

    const before = t.mails.length;
    await t.auth.api.requestPasswordReset({ body: { email: "stuck@example.test", redirectTo: "/reset-password" } });
    const reset = t.mails.slice(before).find((m) => /reset your/i.test(m.subject))!; // verified now, so an ordinary reset link
    expect((await post("/reset-password", { token: tokenFromLink(linkIn(reset)), newPassword: "the stuck persons passphrase 2" })).status).toBe(200);

    const res = await signIn("stuck@example.test", "the stuck persons passphrase 2");
    expect(res.status).toBe(200);
    const s = await t.auth.api.getSession({ headers: new Headers({ cookie: cookieFrom(res) }) });
    expect(actorFromSessionUser(s!.user as never).consentPending).toBe(true); // the existing first-sign-in consent gate applies
    expect((await row("stuck@example.test")).ageConfirmedAt).toBeNull(); // nobody declared 13+ on their behalf
  });

  it("an admin-created member's first real password change still ends the temporary state", async () => {
    await make("made@example.test", true);
    const res = await signIn("made@example.test", TEMP);
    expect((await post("/change-password", { currentPassword: TEMP, newPassword: "my own chosen passphrase 4" })).status).toBe(401); // no cookie: refused
    const changed = await t.auth.handler(
      new Request(`${BASE_URL}/api/auth/change-password`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE_URL, cookie: cookieFrom(res) },
        body: JSON.stringify({ currentPassword: TEMP, newPassword: "my own chosen passphrase 4" }),
      }),
    );
    expect(changed.status).toBe(200);
    expect(await row("made@example.test")).toMatchObject({ mustChangePassword: false, temporaryPasswordExpiresAt: null });
  });
});

describe("legacy accounts: self-registered before this change, with a password the registrant chose, never confirmed", () => {
  // The old flow, still reachable only server-side: this is exactly the shape of the rows that exist in a database that
  // was live before the change (the registrant may be an attacker who typed someone else's address).
  const legacy = async (email = EMAIL, password = "the registrants own password 1") => {
    await t.auth.api.signUpEmail({ body: { name: "Legacy", email, password } });
    return password;
  };

  it("are not pending (they have a credential), so the completion flow does not touch them", async () => {
    await legacy();
    const u = await row();
    expect(await isPendingSignUp(db as never, u.id)).toBe(false);
    await start(EMAIL, "Newcomer"); // sign-up again: treated as an existing account
    expect(await row()).toEqual(u);
    expect(await completionRows()).toHaveLength(0);
  });

  it("no confirmation LINK is ever e-mailed for them: the registrant could use their password right after the owner clicked it", async () => {
    await legacy();
    // signUp (sendOnSignUp) and a correct-password sign-in (sendOnSignIn) both ask Better Auth for a confirmation e-mail
    await signIn(EMAIL, "the registrants own password 1");
    expect(t.mails.length).toBeGreaterThanOrEqual(1);
    for (const m of t.mails) {
      expect(m.subject).toMatch(/finish setting up/i);
      expect(m.text).not.toContain("/verify-email");
      expect(m.text).toContain("/forgot-password");
    }
  });

  it("an old confirmation link that was already e-mailed can no longer confirm the account", async () => {
    await legacy();
    const old = await createEmailVerificationToken("test-secret-test-secret-test-secret-123456", EMAIL);
    const err = await t.auth.api.verifyEmail({ query: { token: old } }).then(() => null, (e) => e);
    expect(err?.body?.code).toBe("VERIFICATION_LINK_RETIRED");
    expect((await row()).emailVerified).toBe(false);
    expect((await signIn(EMAIL, "the registrants own password 1")).status).toBe(403); // still can't sign in
  });

  it("'Forgot password' is the way in: the owner proves the mailbox, the registrant's password dies, sessions are revoked, the account is confirmed", async () => {
    const attackersPassword = await legacy();
    await t.auth.api.requestPasswordReset({ body: { email: EMAIL, redirectTo: "/reset-password" } });
    const reset = t.mails.findLast((m) => /reset your/i.test(m.subject))!;
    expect((await post("/reset-password", { token: tokenFromLink(linkIn(reset)), newPassword: "the real owners new passphrase 8" })).status).toBe(200);
    expect((await row()).emailVerified).toBe(true);
    expect((await signIn(EMAIL, attackersPassword)).status).toBe(401); // the registrant is locked out
    expect((await signIn(EMAIL, "the real owners new passphrase 8")).status).toBe(200);
    // the registrant's 13+ and Terms ticks were not the owner's: the consent gate asks the owner
    expect(await row()).toMatchObject({ ageConfirmedAt: null, termsAcceptedAt: null });
  });

  it("manual verification by an admin does not switch the registrant's password on either", async () => {
    const attackersPassword = await legacy();
    const admin = await makeUser(db, { name: "Admin", role: "admin" });
    const u = await row();
    await adminVerifyUserEmail(db as never, admin, { userId: u.id, expectedEmail: EMAIL, reason: "mail_not_arriving", confirm: true });
    expect(await row()).toMatchObject({ emailVerified: true, ageConfirmedAt: null, termsAcceptedAt: null });
    expect(await credentials(u.id)).toHaveLength(0);
    expect((await signIn(EMAIL, attackersPassword)).status).toBe(401);
    await t.auth.api.requestPasswordReset({ body: { email: EMAIL, redirectTo: "/reset-password" } });
    const reset = t.mails.findLast((m) => /reset your/i.test(m.subject))!;
    expect((await post("/reset-password", { token: tokenFromLink(linkIn(reset)), newPassword: "the real owners new passphrase 8" })).status).toBe(200);
    expect((await signIn(EMAIL, "the real owners new passphrase 8")).status).toBe(200);
  });
});

describe("H-3 acceptance: the registrant cannot keep access once the mailbox owner acts", () => {
  const ATTACKER = "attacker chose this password 1";

  it("whatever the attacker submits, no password of theirs is ever stored, and every way they could sign in stays shut", async () => {
    // 1. the attacker registers the victim's address, smuggling a password in; the service has nowhere to put it
    const smuggled = { name: "Attacker Pick", email: EMAIL, password: ATTACKER, ageConfirmed: true, termsAccepted: true };
    expect(signUpInput.parse({ ...smuggled, website: "" })).not.toHaveProperty("password");
    await start(EMAIL, smuggled.name);
    const pending = await row();
    expect(await credentials(pending.id)).toHaveLength(0);
    expect((await signIn(EMAIL, ATTACKER)).status).toBe(401);
    // 2-3. the victim opens the link and ticks the box, but gives no password: nothing is activated
    const token = await tokenFor();
    await peekCompletionLink(db as never, token);
    expect(await codeOf(finish(token, { password: undefined }))).toBe("VALIDATION");
    expect((await signIn(EMAIL, ATTACKER)).status).toBe(401);
    expect((await row()).emailVerified).toBe(false);
    // 4 + 6. the victim chooses their own password and can sign in with it
    await finish(token, { name: "Real Owner" });
    expect((await signIn(EMAIL, CHOSEN)).status).toBe(200);
    // 5. the attacker's password doesn't work, registering again changes nothing, and they hold no session
    expect((await signIn(EMAIL, ATTACKER)).status).toBe(401);
    await start(EMAIL, "Attacker Again");
    expect((await signIn(EMAIL, ATTACKER)).status).toBe(401);
    expect(await credentials(pending.id)).toHaveLength(1);
    expect(await sessions()).toHaveLength(1); // the owner's own sign-in, only
  });
});

describe("rejecting: 'I didn't create this account'", () => {
  /** The typed name or address anywhere in an audit row, except in targetId: a random account id, which can spell "mei" by chance. */
  const personalDataIn = ({ targetId: _randomId, ...row }: typeof auditLog.$inferSelect) => JSON.stringify(row).match(/mei|attacker|example\.test/i)?.[0] ?? null;

  it("deletes the pending account and every link for it; none can be used afterwards, and the audit row holds no personal data", async () => {
    await start(EMAIL, "Attacker Pick");
    const first = await tokenFor();
    await start(EMAIL, "Attacker Again");
    const second = await tokenFor();
    expect(second).not.toBe(first);
    const { id } = await row();
    await reject(first);
    expect(await row()).toBeUndefined();
    expect(await completionRows()).toHaveLength(0);
    for (const token of [first, second]) {
      expect(await peekCompletionLink(db as never, token)).toBeNull();
      expect(await codeOf(finish(token))).toBe("NOT_FOUND");
      expect(await codeOf(reject(token))).toBe("NOT_FOUND"); // replay
    }
    const [audit] = await db.select().from(auditLog).where(eq(auditLog.action, "account.signup_rejected"));
    expect(audit).toMatchObject({ targetId: id, actorId: null, details: { via: "signup-link" } });
    expect(personalDataIn(audit)).toBeNull();
  });

  it("the personal-data check ignores a random id that happens to spell a name, and still catches a real leak in any other field", async () => {
    await start(EMAIL, "Attacker Pick");
    const token = await tokenFor();
    const unlucky = "AbCdEfGhMeIjKlMnOpQrStUvWxYz0123"; // contains "MeI"
    await db.update(user).set({ id: unlucky });
    await db.update(verification).set({ value: unlucky });
    await reject(token);
    const [audit] = await db.select().from(auditLog).where(eq(auditLog.action, "account.signup_rejected"));
    expect(audit.targetId).toBe(unlucky);
    expect(personalDataIn(audit)).toBeNull();
    for (const leak of [{ details: { via: "signup-link", name: "Attacker Pick" } }, { details: { email: EMAIL } }, { actorId: EMAIL }, { action: "account.signup_rejected:Mei Ling" }, { targetType: "Attacker Pick" }]) {
      expect(personalDataIn({ ...audit, ...leak }), JSON.stringify(leak)).not.toBeNull();
    }
  });

  it("the real owner can still register the address afterwards", async () => {
    await start(EMAIL, "Attacker Pick");
    await reject(await tokenFor());
    await start(EMAIL, "Real Owner");
    await finish(await tokenFor(), { name: "Real Owner" });
    expect((await signIn(EMAIL, CHOSEN)).status).toBe(200);
  });

  it("can never touch a real account: a finished one, an admin-created one, or a legacy one with a password", async () => {
    const { id } = await registerMember(t, db);
    await t.auth.api.signUpEmail({ body: { name: "Legacy", email: "legacy@example.test", password: PASSWORD } });
    const admin = await makeUser(db, { name: "Admin", role: "admin" });
    const made = await adminCreateUser(db as never, t.auth, admin, { email: "made@example.test", name: "Made Person", password: PASSWORD, bypassEmailVerification: false });
    const before = { users: await db.select().from(user), accounts: await db.select().from(account) };
    for (const userId of [id, made.id, (await row("legacy@example.test")).id, admin.id]) {
      expect(await codeOf(reject(await issueCompletionToken(db as never, userId)))).toBe("NOT_FOUND"); // even with a link minted for it
    }
    expect(await db.select().from(user)).toEqual(before.users);
    expect(await db.select().from(account)).toEqual(before.accounts);
    expect((await signIn(EMAIL, PASSWORD)).status).toBe(200);
  });

  it("leaves other pending registrations alone", async () => {
    await start(EMAIL);
    await start("second@example.test", "Second");
    await reject(await tokenFor(EMAIL));
    expect(await codeOf(finish(await tokenFor("second@example.test"), { name: "Second" }))).toBe("OK");
  });

  it("an expired link rejects nothing; junk and extra fields are refused", async () => {
    await start();
    const token = await tokenFor();
    expect(await codeOf(rejectSignUp(db as never, { token, userId: "someone" }))).toBe("VALIDATION");
    expect(await codeOf(reject(undefined))).toBe("VALIDATION");
    expect(await codeOf(reject("x".repeat(43)))).toBe("NOT_FOUND");
    await db.update(verification).set({ expiresAt: new Date(Date.now() - 1000) }).where(like(verification.identifier, "complete-signup:%"));
    expect(await codeOf(reject(token))).toBe("NOT_FOUND");
    expect(await row()).toBeTruthy();
  });

  it("finishing and rejecting at once, through two different links: exactly one wins, and the result is consistent", async () => {
    await start();
    const a = await tokenFor();
    await start();
    const b = await tokenFor();
    const results = await Promise.all([codeOf(finish(a)), codeOf(reject(b))]);
    expect([...results].sort()).toEqual(["NOT_FOUND", "OK"]);
    expect(Boolean(await row())).toBe(results[0] === "OK");
    expect(await completionRows()).toHaveLength(0);
  });
});
