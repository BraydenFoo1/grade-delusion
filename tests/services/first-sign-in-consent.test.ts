import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { auditLog, user } from "@/lib/db/schema";
import { actorFromSessionUser, assertActorForLevel, assertCanParticipate, type Actor } from "@/lib/platform/actor";
import { AppError } from "@/lib/platform/errors";
import { adminCreateUser } from "@/lib/services/admin-users";
import { confirmConsent } from "@/lib/services/consent";
import { cookieFrom, createTestAuth, PASSWORD } from "../helpers/auth";
import { createTestDb, makeUser, resetDb, type TestDb } from "../helpers/db";
import { registerMember } from "../helpers/signup";

let db: TestDb;
let close: () => Promise<void>;
let t: ReturnType<typeof createTestAuth>;
let admin: Actor;
const TEMP = "a temporary password 1";
const EMAIL = "fresh.user@example.test";

beforeAll(async () => {
  ({ db, close } = await createTestDb());
});
afterAll(async () => close());
beforeEach(async () => {
  await resetDb(db);
  t = createTestAuth(db);
  admin = await makeUser(db, { name: "Admin", role: "admin" });
});

const create = () => adminCreateUser(db, t.auth, admin, { email: EMAIL, name: "Fresh User", password: TEMP, bypassEmailVerification: true, confirmEmail: EMAIL });
const row = async () => (await db.select().from(user).where(eq(user.email, EMAIL)))[0];
const code = (fn: () => void) => {
  try {
    fn();
  } catch (e) {
    return e instanceof AppError ? `${e.code}:${e.message}` : "OTHER";
  }
};
async function codeOf(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    return e instanceof AppError ? e.code : `OTHER:${(e as Error).message}`;
  }
}
/** The actor exactly as production builds it: from a real Better Auth session. */
async function actorFromRealSession(cookie: string): Promise<Actor> {
  const s = await t.auth.api.getSession({ headers: new Headers({ cookie }) });
  return actorFromSessionUser(s!.user as never);
}

describe("admin-created accounts carry no personal declarations", () => {
  it("leaves age and terms timestamps empty, and says so in the audit entry", async () => {
    await create();
    const r = await row();
    expect(r.ageConfirmedAt).toBeNull();
    expect(r.termsAcceptedAt).toBeNull();
    const [e] = await db.select().from(auditLog).where(eq(auditLog.action, "user.created_by_admin"));
    expect(e.details).toMatchObject({ personalConsentPending: true });
  });

  it("public sign-up records both declarations, but only when the mailbox owner completes it (see signup-completion.test.ts)", async () => {
    await registerMember(t, db, { email: "mei@example.test" });
    const [r] = await db.select().from(user).where(eq(user.email, "mei@example.test"));
    expect(r.ageConfirmedAt).toBeInstanceOf(Date);
    expect(r.termsAcceptedAt).toBeInstanceOf(Date);
  });

  it("a forged timestamp in a sign-up request is never kept", async () => {
    await t.auth.api.signUpEmail({ body: { name: "Forge Test", email: "forge@example.test", password: PASSWORD, ageConfirmedAt: "2001-01-01" } as never }).catch(() => undefined);
    const [r] = await db.select().from(user).where(eq(user.email, "forge@example.test"));
    if (r) expect(r.ageConfirmedAt!.getFullYear()).toBeGreaterThanOrEqual(new Date().getFullYear());
  });
});

describe("the actor", () => {
  it("is consent-pending when either timestamp is empty, and fails closed when the fields are absent", () => {
    const base = { id: "u", name: "U", role: "user", emailVerified: true };
    expect(actorFromSessionUser({ ...base, ageConfirmedAt: new Date(), termsAcceptedAt: new Date() }).consentPending).toBe(false);
    expect(actorFromSessionUser({ ...base, ageConfirmedAt: null, termsAcceptedAt: new Date() }).consentPending).toBe(true);
    expect(actorFromSessionUser({ ...base, ageConfirmedAt: new Date(), termsAcceptedAt: null }).consentPending).toBe(true);
    expect(actorFromSessionUser(base).consentPending).toBe(true);
  });

  it("comes out of a real Better Auth session with the right flags", async () => {
    await create();
    const res = await t.auth.api.signInEmail({ body: { email: EMAIL, password: TEMP }, asResponse: true });
    const a = await actorFromRealSession(cookieFrom(res));
    expect(a).toMatchObject({ role: "user", emailVerified: true, mustChangePassword: true, consentPending: true });
  });
});

describe("the gate, by level (pure rule used by every server action)", () => {
  const ok: Actor = { id: "u", name: "U", role: "user", emailVerified: true, banned: false, banExpires: null, mustChangePassword: false, consentPending: false };
  it("lets a fully set-up member through at every level they qualify for", () => {
    for (const level of ["user", "participant", "setup"] as const) expect(code(() => assertActorForLevel(ok, level))).toBeUndefined();
  });
  it("blocks every level except 'setup' while consent is pending", () => {
    const pending = { ...ok, consentPending: true };
    for (const level of ["user", "participant"] as const) expect(code(() => assertActorForLevel(pending, level)), level).toMatch(/^FORBIDDEN:/);
    expect(code(() => assertActorForLevel({ ...pending, role: "admin" }, "admin"))).toMatch(/^FORBIDDEN:/);
    expect(code(() => assertActorForLevel({ ...pending, role: "moderator" }, "staff"))).toMatch(/^FORBIDDEN:/);
    expect(code(() => assertActorForLevel(pending, "setup"))).toBeUndefined();
    expect(code(() => assertCanParticipate(pending))).toMatch(/^FORBIDDEN:/);
  });
  it("'setup' still requires the temporary password to have been replaced first (the admin who set it can't consent for them)", () => {
    const temp = { ...ok, consentPending: true, mustChangePassword: true };
    expect(code(() => assertActorForLevel(temp, "setup"))).toMatch(/^FORBIDDEN:/);
    expect(code(() => assertActorForLevel({ ...temp, temporaryPasswordExpiresAt: new Date(Date.now() - 1) }, "setup"))).toMatch(/^UNAUTHENTICATED:/);
  });
  it("actorOrThrow and run() delegate to that one function", () => {
    const src = readFileSync("lib/auth/session.ts", "utf8");
    const fn = src.slice(src.indexOf("export async function actorOrThrow"));
    expect(fn).toContain("assertActorForLevel(actor, level)");
    expect(readFileSync("lib/actions/run.ts", "utf8")).toContain('"setup"');
  });
});

describe("confirmConsent", () => {
  it("stamps both declarations for the acting user only, and audits it", async () => {
    await create();
    const other = await makeUser(db, { name: "Other Pending" });
    await db.update(user).set({ ageConfirmedAt: null, termsAcceptedAt: null }).where(eq(user.id, other.id));
    const r = await row();
    const actor: Actor = { id: r.id, name: r.name, role: "user", emailVerified: true, banned: false, banExpires: null };
    await confirmConsent(db, actor, { ageConfirmed: true, termsAccepted: true });
    const after = await row();
    expect(after.ageConfirmedAt).toBeInstanceOf(Date);
    expect(after.termsAcceptedAt).toBeInstanceOf(Date);
    const [o] = await db.select().from(user).where(eq(user.id, other.id));
    expect(o.ageConfirmedAt).toBeNull();
    const events = await db.select().from(auditLog).where(eq(auditLog.action, "account.consent_confirmed"));
    expect(events).toHaveLength(1);
    expect(events[0].actorId).toBe(r.id);
    expect(JSON.stringify(events[0])).not.toContain("example.test");
  });

  it("requires both boxes, rejects unknown keys, and writes nothing when refused", async () => {
    await create();
    const r = await row();
    const actor: Actor = { id: r.id, name: r.name, role: "user", emailVerified: true, banned: false, banExpires: null };
    for (const bad of [{ ageConfirmed: true }, { termsAccepted: true }, { ageConfirmed: false, termsAccepted: true }, { ageConfirmed: true, termsAccepted: false }, { ageConfirmed: true, termsAccepted: true, userId: "x" }, { ageConfirmed: true, termsAccepted: true, ageConfirmedAt: "2001-01-01" }]) {
      expect(await codeOf(confirmConsent(db, actor, bad)), JSON.stringify(bad)).toBe("VALIDATION");
    }
    expect((await row()).ageConfirmedAt).toBeNull();
    expect(await db.select().from(auditLog).where(eq(auditLog.action, "account.consent_confirmed"))).toHaveLength(0);
  });

  it("is idempotent: a second confirmation keeps the original timestamps and adds no audit entry", async () => {
    await create();
    const r = await row();
    const actor: Actor = { id: r.id, name: r.name, role: "user", emailVerified: true, banned: false, banExpires: null };
    await confirmConsent(db, actor, { ageConfirmed: true, termsAccepted: true });
    const first = await row();
    await new Promise((res) => setTimeout(res, 20));
    await confirmConsent(db, actor, { ageConfirmed: true, termsAccepted: true });
    const second = await row();
    expect(second.ageConfirmedAt!.getTime()).toBe(first.ageConfirmedAt!.getTime());
    expect(second.termsAcceptedAt!.getTime()).toBe(first.termsAcceptedAt!.getTime());
    expect(await db.select().from(auditLog).where(eq(auditLog.action, "account.consent_confirmed"))).toHaveLength(1);
  });
});

describe("a half-filled record", () => {
  it("fills only the missing declaration and keeps the date of the one already on file", async () => {
    await create();
    const r = await row();
    const original = new Date("2026-01-02T03:04:05Z");
    await db.update(user).set({ ageConfirmedAt: original }).where(eq(user.id, r.id));
    const actor: Actor = { id: r.id, name: r.name, role: "user", emailVerified: true, banned: false, banExpires: null };
    await confirmConsent(db, actor, { ageConfirmed: true, termsAccepted: true });
    const after = await row();
    expect(after.ageConfirmedAt!.getTime()).toBe(original.getTime());
    expect(after.termsAcceptedAt).toBeInstanceOf(Date);
    expect(after.termsAcceptedAt!.getTime()).toBeGreaterThan(original.getTime());
  });
});

describe("the whole first sign-in, against real Better Auth", () => {
  it("temp password -> forced change -> consent -> may participate", async () => {
    await create();
    const res = await t.auth.api.signInEmail({ body: { email: EMAIL, password: TEMP }, asResponse: true });
    const cookie = cookieFrom(res);
    let a = await actorFromRealSession(cookie);
    expect(code(() => assertActorForLevel(a, "participant"))).toMatch(/^FORBIDDEN:/);
    expect(code(() => assertActorForLevel(a, "setup"))).toMatch(/^FORBIDDEN:/); // password first

    // Changing the password revokes every old session and hands the browser a fresh one: continue with that cookie.
    const changed = await t.auth.api.changePassword({ body: { currentPassword: TEMP, newPassword: "my brand new password 9", revokeOtherSessions: true }, headers: new Headers({ cookie }), asResponse: true });
    expect(changed.status).toBe(200);
    const fresh = cookieFrom(changed);
    expect(await t.auth.api.getSession({ headers: new Headers({ cookie }) })).toBeNull(); // the old cookie is dead
    a = await actorFromRealSession(fresh);
    expect(a.mustChangePassword).toBe(false);
    expect(a.consentPending).toBe(true);
    expect(code(() => assertActorForLevel(a, "participant"))).toMatch(/^FORBIDDEN:/);
    expect(code(() => assertActorForLevel(a, "setup"))).toBeUndefined();

    await confirmConsent(db, a, { ageConfirmed: true, termsAccepted: true });
    a = await actorFromRealSession(fresh);
    expect(a.consentPending).toBe(false);
    expect(code(() => assertActorForLevel(a, "participant"))).toBeUndefined();
  });
});
