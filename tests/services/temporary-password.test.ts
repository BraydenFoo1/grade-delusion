import { readFileSync, readdirSync } from "node:fs";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { account, session, user } from "@/lib/db/schema";
import { sql } from "drizzle-orm";
import { assertActorForLevel, assertCanParticipate, assertPasswordCurrent, isTemporaryPasswordExpired, type Actor } from "@/lib/platform/actor";
import { AppError } from "@/lib/platform/errors";
import { adminCreateUser } from "@/lib/services/admin-users";
import { cookieFrom, createTestAuth, linkIn, tokenFromLink } from "../helpers/auth";
import { createTestDb, makeUser, resetDb, type TestDb } from "../helpers/db";

let db: TestDb;
let close: () => Promise<void>;
let t: ReturnType<typeof createTestAuth>;
let admin: Actor;
const TEMP = "a temporary password 1";
const EMAIL = "temp.user@example.test";

beforeAll(async () => {
  ({ db, close } = await createTestDb());
});
afterAll(async () => close());
beforeEach(async () => {
  await resetDb(db);
  t = createTestAuth(db);
  admin = await makeUser(db, { name: "Admin", role: "admin" });
  await adminCreateUser(db, t.auth, admin, { email: EMAIL, name: "Temp User", password: TEMP, bypassEmailVerification: true, confirmEmail: EMAIL });
});

const row = async () => (await db.select().from(user).where(eq(user.email, EMAIL)))[0];
const signIn = (password = TEMP) => t.auth.api.signInEmail({ body: { email: EMAIL, password }, asResponse: true });
const expire = () => db.update(user).set({ temporaryPasswordExpiresAt: new Date(Date.now() - 1000) }).where(eq(user.email, EMAIL));
const asActor = (r: Awaited<ReturnType<typeof row>>): Actor => ({
  id: r.id, name: r.name, role: "user", emailVerified: r.emailVerified, banned: r.banned, banExpires: r.banExpires,
  mustChangePassword: r.mustChangePassword, temporaryPasswordExpiresAt: r.temporaryPasswordExpiresAt,
});
const throws = (fn: () => void) => {
  try {
    fn();
  } catch (e) {
    return e instanceof AppError ? e.code : "OTHER";
  }
};

describe("expiry", () => {
  it("lets the temporary password sign in before the deadline", async () => {
    expect((await signIn()).status).toBe(200);
  });

  it("refuses sign-in after the deadline even with the right password, and creates no session", async () => {
    await expire();
    const res = await signIn();
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("TEMPORARY_PASSWORD_EXPIRED"); // distinct from "e-mail not verified" for the sign-in form
    expect(await db.select().from(session)).toHaveLength(0);
  });

  it("does not reveal expiry to someone who does not know the password", async () => {
    await expire();
    const wrong = await signIn("not the password at all");
    expect(wrong.status).toBe(401);
  });

  it("an already-open session stops being an actor once the deadline passes", () => {
    const a = { mustChangePassword: true, temporaryPasswordExpiresAt: new Date(Date.now() - 1) };
    expect(isTemporaryPasswordExpired(a)).toBe(true);
    expect(throws(() => assertPasswordCurrent(a))).toBe("UNAUTHENTICATED");
  });

  it("a password reset recovers an expired account, clears the flags and revokes sessions", async () => {
    await expire();
    await t.auth.api.requestPasswordReset({ body: { email: EMAIL, redirectTo: "/reset-password" } });
    const token = tokenFromLink(linkIn(t.mails.at(-1)!));
    await t.auth.api.resetPassword({ body: { token, newPassword: "chosen by the owner 55" } });
    const r = await row();
    expect(r.mustChangePassword).toBe(false);
    expect(r.temporaryPasswordExpiresAt).toBeNull();
    expect((await signIn("chosen by the owner 55")).status).toBe(200);
    expect((await signIn(TEMP)).status).toBe(401);
  });
});

describe("password change", () => {
  it("clears both flags, replaces the hash and revokes the other sessions", async () => {
    const a = await signIn();
    const b = await signIn();
    expect((await db.select().from(session)).length).toBe(2);
    const before = (await db.select().from(account).where(eq(account.userId, (await row()).id)))[0].password;
    await t.auth.api.changePassword({
      body: { currentPassword: TEMP, newPassword: "my brand new password 9", revokeOtherSessions: true },
      headers: new Headers({ cookie: cookieFrom(a) }),
    });
    const r = await row();
    expect(r.mustChangePassword).toBe(false);
    expect(r.temporaryPasswordExpiresAt).toBeNull();
    expect((await db.select().from(account).where(eq(account.userId, r.id)))[0].password).not.toBe(before);
    expect((await db.select().from(session)).length).toBe(1); // only the session that changed it
    expect(b.status).toBe(200);
    expect((await signIn(TEMP)).status).toBe(401);
  });
});

describe("enforcement boundary", () => {
  it("every participation check refuses a temporary-password actor, whatever else is true", async () => {
    const actor = asActor(await row());
    expect(throws(() => assertCanParticipate(actor))).toBe("FORBIDDEN");
    expect(throws(() => assertPasswordCurrent(actor))).toBe("FORBIDDEN");
    expect(throws(() => assertPasswordCurrent({ ...actor, mustChangePassword: false }))).toBeUndefined();
  });

  it("actorOrThrow applies the temporary-password rule to every level through the one shared function", () => {
    const src = readFileSync("lib/auth/session.ts", "utf8");
    const fn = src.slice(src.indexOf("export async function actorOrThrow"));
    expect(fn).toContain("assertActorForLevel(actor, level)");
    const a = { id: "u", name: "U", role: "admin", emailVerified: true, banned: false, banExpires: null, mustChangePassword: true, temporaryPasswordExpiresAt: new Date(Date.now() + 1e6), consentPending: false } as Actor;
    for (const level of ["user", "participant", "staff", "admin", "setup"] as const) expect(throws(() => assertActorForLevel(a, level)), level).toBe("FORBIDDEN");
  });

  it("getActor returns nobody (and deletes the sessions) for an expired temporary-password session", () => {
    const src = readFileSync("lib/auth/session.ts", "utf8");
    const block = src.slice(src.indexOf("if (isTemporaryPasswordExpired(actor))"));
    expect(block.slice(0, 260)).toMatch(/delete\(sessionTable\)[\s\S]*return null/);
  });

  it("every server action in app/actions goes through run() (so through actorOrThrow), except the public sign-up steps", () => {
    for (const f of readdirSync("app/actions")) {
      const src = readFileSync(`app/actions/${f}`, "utf8");
      const bodies = src.split(/^export async function /m).slice(1);
      for (const b of bodies) {
        const name = b.slice(0, b.indexOf("("));
        if (["signUpAction", "completeSignUpAction", "rejectSignUpAction"].includes(name)) continue; // public, pre-account: guarded by CAPTCHA, throttles and the single-use link
        expect(b, `${f}:${name}`).toMatch(/\brun\(/);
      }
    }
  });
});

describe("expiry also ends sessions that were already open (every Better Auth route, not just our actions)", () => {
  const withCookie = (res: Response) => new Headers({ cookie: cookieFrom(res) });

  it("refuses password change, session listing and deletion with an expired session, deletes the sessions, changes nothing", async () => {
    const a = await signIn();
    await signIn();
    expect((await db.select().from(session)).length).toBe(2);
    await expire();
    const before = (await db.select().from(account).where(eq(account.userId, (await row()).id)))[0].password;

    for (const call of [
      () => t.auth.api.changePassword({ body: { currentPassword: TEMP, newPassword: "attacker chosen password 1", revokeOtherSessions: false }, headers: withCookie(a) }),
      () => t.auth.api.listSessions({ headers: withCookie(a) }),
      () => t.auth.api.revokeOtherSessions({ headers: withCookie(a) }),
    ]) {
      const err = await call().then(() => null, (e) => e);
      expect(err?.statusCode ?? err?.status).toBe(401);
    }
    expect(await db.select().from(session)).toHaveLength(0);
    expect((await db.select().from(account).where(eq(account.userId, (await row()).id)))[0].password).toBe(before);
    expect((await signIn()).status).toBe(403);
  });

  it("get-session says nobody is signed in", async () => {
    const a = await signIn();
    await expire();
    expect(await t.auth.api.getSession({ headers: withCookie(a) })).toBeNull();
    expect(await db.select().from(session)).toHaveLength(0);
  });

  it("leaves sessions of members who are not on a temporary password alone", async () => {
    const m = await makeUser(db, { name: "Regular Member", email: "regular@example.test" });
    await db.update(user).set({ temporaryPasswordExpiresAt: new Date(Date.now() - 1000) }).where(eq(user.id, m.id)); // stale value, flag false
    const pw = "regular member password 1";
    const ctx = await t.auth.$context;
    await db.insert(account).values({ id: "acct-reg", accountId: m.id, providerId: "credential", userId: m.id, password: await ctx.password.hash(pw) });
    const res = await t.auth.api.signInEmail({ body: { email: "regular@example.test", password: pw }, asResponse: true });
    expect(res.status).toBe(200);
    expect(await t.auth.api.getSession({ headers: withCookie(res) })).not.toBeNull();
  });
});

describe("password change revokes the other sessions on the server, whatever the client asked", () => {
  it("temporary-password user: revokeOtherSessions:false is overridden", async () => {
    const a = await signIn();
    await signIn();
    await signIn();
    expect((await db.select().from(session)).length).toBe(3);
    await t.auth.api.changePassword({
      body: { currentPassword: TEMP, newPassword: "my brand new password 9", revokeOtherSessions: false },
      headers: new Headers({ cookie: cookieFrom(a) }),
    });
    expect((await db.select().from(session)).length).toBe(1);
  });

  it("omitting the field is overridden too", async () => {
    const a = await signIn();
    await signIn();
    await t.auth.api.changePassword({ body: { currentPassword: TEMP, newPassword: "my brand new password 9" }, headers: new Headers({ cookie: cookieFrom(a) }) });
    expect((await db.select().from(session)).length).toBe(1);
  });

  it("does not change behaviour for ordinary members (scope check)", async () => {
    const m = await makeUser(db, { name: "Scope Member", email: "scope@example.test" });
    const pw = "scope member password 1";
    const ctx = await t.auth.$context;
    await db.insert(account).values({ id: "acct-scope", accountId: m.id, providerId: "credential", userId: m.id, password: await ctx.password.hash(pw) });
    const s1 = await t.auth.api.signInEmail({ body: { email: "scope@example.test", password: pw }, asResponse: true });
    await t.auth.api.signInEmail({ body: { email: "scope@example.test", password: pw }, asResponse: true });
    await t.auth.api.changePassword({ body: { currentPassword: pw, newPassword: "scope member new password 2", revokeOtherSessions: false }, headers: new Headers({ cookie: cookieFrom(s1) }) });
    expect((await db.select().from(session).where(eq(session.userId, m.id))).length).toBe(2);
  });
});

describe("database consistency (migration 0003 CHECK)", () => {
  it("refuses a temporary password with no deadline", async () => {
    await expect(db.execute(sql`insert into "user" (id, name, email, email_verified, role, banned, must_change_password, temp_password_expires_at) values ('chk1','Chk','chk1@example.test',true,'user',false,true,null)`)).rejects.toThrow();
  });
  it("accepts the legal combinations", async () => {
    await db.execute(sql`insert into "user" (id, name, email, email_verified, role, banned, must_change_password, temp_password_expires_at) values ('chk2','Chk','chk2@example.test',true,'user',false,true,now() + interval '1 day')`);
    await db.execute(sql`insert into "user" (id, name, email, email_verified, role, banned, must_change_password, temp_password_expires_at) values ('chk3','Chk','chk3@example.test',true,'user',false,false,null)`);
    await db.execute(sql`insert into "user" (id, name, email, email_verified, role, banned, must_change_password, temp_password_expires_at) values ('chk4','Chk','chk4@example.test',true,'user',false,false,now())`); // stale value after a flag clear is harmless
  });
});
