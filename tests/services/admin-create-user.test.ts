import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { account, auditLog, session, user } from "@/lib/db/schema";
import type { Actor } from "@/lib/platform/actor";
import { assertCanParticipate } from "@/lib/platform/actor";
import { AppError } from "@/lib/platform/errors";
import { adminCreateUser } from "@/lib/services/admin-users";
import { BASE_URL, cookieFrom, createTestAuth, linkIn, PASSWORD, tokenFromLink } from "../helpers/auth";
import { createTestDb, makeUser, resetDb, type TestDb } from "../helpers/db";

let db: TestDb;
let close: () => Promise<void>;
let admin: Actor, mod: Actor, member: Actor;
let t: ReturnType<typeof createTestAuth>;

beforeAll(async () => {
  ({ db, close } = await createTestDb());
});
afterAll(async () => close());
beforeEach(async () => {
  await resetDb(db);
  t = createTestAuth(db);
  admin = await makeUser(db, { name: "Admin", role: "admin", email: "admin@example.test" });
  mod = await makeUser(db, { name: "Mod", role: "moderator" });
  member = await makeUser(db, { name: "Member" });
});

const input = (o: Record<string, unknown> = {}) => {
  const base = { email: "New.Person@Example.test ", name: "New Person", password: "a temporary password 1", bypassEmailVerification: false, ...o };
  // Bypass needs the address typed a second time; tests that don't care about that supply it automatically.
  return base.bypassEmailVerification && !("confirmEmail" in o) ? { ...base, confirmEmail: base.email } : base;
};
const create = (actor: Actor, o: Record<string, unknown> = {}) => adminCreateUser(db, t.auth, actor, input(o));
async function code(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    return e instanceof AppError ? e.code : `OTHER:${(e as Error).message}`;
  }
}
const byEmail = async (email: string) => (await db.select().from(user).where(eq(user.email, email)).limit(1))[0];
const userCount = async () => (await db.select().from(user)).length;

describe("authorization", () => {
  it("rejects members and moderators and creates nothing", async () => {
    const before = await userCount();
    expect(await code(create(member))).toBe("FORBIDDEN");
    expect(await code(create(mod))).toBe("FORBIDDEN");
    expect(await userCount()).toBe(before);
    expect(t.mails).toHaveLength(0);
  });

  it("trusts the database role, not the actor object it is handed (forged or stale admin)", async () => {
    await makeUser(db, { name: "Second Admin", role: "admin" }); // the last-admin trigger would block the demotion otherwise
    const forged: Actor = { ...member, role: "admin" };
    expect(await code(create(forged))).toBe("FORBIDDEN");
    await db.update(user).set({ role: "user" }).where(eq(user.id, admin.id)); // demoted after the request began
    expect(await code(create(admin))).toBe("FORBIDDEN");
  });

  it("rejects a suspended admin", async () => {
    await db.update(user).set({ banned: true }).where(eq(user.id, admin.id));
    expect(await code(create({ ...admin }))).toBe("FORBIDDEN");
  });

  it("is not reachable through Better Auth's HTTP routes", async () => {
    const res = await t.auth.handler(
      new Request(`${BASE_URL}/api/auth/admin/create-user`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE_URL },
        body: JSON.stringify({ email: "x@example.test", password: PASSWORD, name: "Sneaky", role: "admin", data: { emailVerified: true } }),
      }),
    );
    expect(res.status).toBe(404);
    expect(await byEmail("x@example.test")).toBeUndefined();
  });

  it("ordinary sign-up cannot set emailVerified, role or mustChangePassword", async () => {
    for (const extra of [{ emailVerified: true }, { role: "admin" }, { mustChangePassword: false }]) {
      await t.auth.api
        .signUpEmail({ body: { name: "Sneaky", email: "sneaky@example.test", password: PASSWORD, ...extra } as never })
        .catch(() => undefined); // refusing outright is fine too
      const row = await byEmail("sneaky@example.test");
      if (row) {
        expect(row.emailVerified).toBe(false);
        expect(row.role).toBe("user");
        await db.delete(user).where(eq(user.id, row.id));
      }
    }
  });
});

describe("account creation", () => {
  it("normalises the email, always assigns the user role and stores only a hash", async () => {
    await create(admin);
    const row = await byEmail("new.person@example.test");
    expect(row.role).toBe("user");
    expect(row.name).toBe("New Person");
    const [acct] = await db.select().from(account).where(eq(account.userId, row.id));
    expect(acct.providerId).toBe("credential");
    expect(acct.password).toBeTruthy();
    expect(acct.password).not.toContain("a temporary password 1");
  });

  it("refuses any attempt to request a role or extra fields", async () => {
    expect(await code(create(admin, { role: "admin" }))).toBe("VALIDATION");
    expect(await code(create(admin, { data: { role: "admin" } }))).toBe("VALIDATION");
    expect(await code(create(admin, { emailVerified: true }))).toBe("VALIDATION");
    expect(await byEmail("new.person@example.test")).toBeUndefined();
  });

  it("rejects invalid emails, names and short passwords with the existing rules", async () => {
    expect(await code(create(admin, { email: "nope" }))).toBe("VALIDATION");
    expect(await code(create(admin, { name: "a@b.com" }))).toBe("VALIDATION");
    expect(await code(create(admin, { password: "short" }))).toBe("VALIDATION");
    expect(await code(create(admin, { name: "Admin" }))).toBe("VALIDATION"); // reserved staff-lookalike name
  });

  it("rejects a duplicate email (any case) without touching the existing account", async () => {
    await create(admin);
    const before = await byEmail("new.person@example.test");
    expect(await code(create(admin, { email: "NEW.person@example.test", name: "Other Person", password: "another password 22" }))).toBe("CONFLICT");
    const after = await byEmail("new.person@example.test");
    expect(after.name).toBe(before.name);
    expect(await userCount()).toBe(4);
  });

  it("handles simultaneous duplicate requests: exactly one account", async () => {
    const results = await Promise.all([1, 2, 3].map(() => code(create(admin, { email: "race@example.test" }))));
    expect(results.filter((r) => r === undefined), JSON.stringify(results)).toHaveLength(1);
    expect(results.filter((r) => r === "CONFLICT"), JSON.stringify(results)).toHaveLength(2);
    expect((await db.select().from(user).where(eq(user.email, "race@example.test"))).length).toBe(1);
  });
});

describe("email verification", () => {
  it("bypass: verified immediately, no email sent, can sign in", async () => {
    await create(admin, { bypassEmailVerification: true });
    expect(t.mails).toHaveLength(0);
    expect((await byEmail("new.person@example.test")).emailVerified).toBe(true);
    const res = await t.auth.api.signInEmail({ body: { email: "new.person@example.test", password: "a temporary password 1" }, asResponse: true });
    expect(res.status).toBe(200);
  });

  it("no bypass: unverified, a verification email is sent, sign-in is refused until the link is used", async () => {
    await create(admin);
    expect((await byEmail("new.person@example.test")).emailVerified).toBe(false);
    expect(t.mails).toHaveLength(1);
    expect(t.mails[0].to).toBe("new.person@example.test");
    const blocked = await t.auth.api.signInEmail({ body: { email: "new.person@example.test", password: "a temporary password 1" }, asResponse: true });
    expect(blocked.status).toBe(403);
    await t.auth.api.verifyEmail({ query: { token: tokenFromLink(linkIn(t.mails[0])) } });
    expect((await byEmail("new.person@example.test")).emailVerified).toBe(true);
    const ok = await t.auth.api.signInEmail({ body: { email: "new.person@example.test", password: "a temporary password 1" }, asResponse: true });
    expect(ok.status).toBe(200);
  });
});

describe("temporary password", () => {
  it("blocks participation until the password is changed, then clears", async () => {
    await create(admin, { bypassEmailVerification: true });
    const row = await byEmail("new.person@example.test");
    expect(row.mustChangePassword).toBe(true);
    const actor = { id: row.id, name: row.name, role: "user", emailVerified: true, banned: false, banExpires: null, mustChangePassword: row.mustChangePassword } as Actor;
    expect(() => assertCanParticipate(actor)).toThrow(AppError);

    const signIn = await t.auth.api.signInEmail({ body: { email: row.email, password: "a temporary password 1" }, asResponse: true });
    await t.auth.api.changePassword({
      body: { currentPassword: "a temporary password 1", newPassword: "my brand new password 9", revokeOtherSessions: true },
      headers: new Headers({ cookie: cookieFrom(signIn) }),
    });
    expect((await byEmail(row.email)).mustChangePassword).toBe(false);
    expect(() => assertCanParticipate({ ...actor, mustChangePassword: false })).not.toThrow();
  });

  it("is also cleared by a password reset", async () => {
    await create(admin, { bypassEmailVerification: true });
    await t.auth.api.requestPasswordReset({ body: { email: "new.person@example.test", redirectTo: "/reset-password" } });
    const token = tokenFromLink(linkIn(t.mails.at(-1)!));
    await t.auth.api.resetPassword({ body: { token, newPassword: "reset password value 7" } });
    expect((await byEmail("new.person@example.test")).mustChangePassword).toBe(false);
  });
});

describe("audit log", () => {
  it("records actor, created user, bypass choice and time, but no password or email", async () => {
    await create(admin, { bypassEmailVerification: true });
    const row = await byEmail("new.person@example.test");
    const rows = await db.select().from(auditLog).where(eq(auditLog.action, "user.created_by_admin"));
    expect(rows).toHaveLength(1);
    const [e] = rows;
    expect(e.actorId).toBe(admin.id);
    expect(e.targetId).toBe(row.id);
    expect(e.details).toMatchObject({ emailVerificationBypassed: true });
    expect(Number.isNaN(Date.parse((e.details as { createdAt: string }).createdAt))).toBe(false);
    const text = JSON.stringify(e);
    expect(text).not.toContain("temporary password");
    expect(text).not.toContain("example.test");
  });

  it("writes nothing for refused attempts", async () => {
    await code(create(member));
    await code(create(admin, { email: "bad" }));
    expect(await db.select().from(auditLog).where(and(eq(auditLog.action, "user.created_by_admin")))).toHaveLength(0);
  });
});

describe("abuse limits", () => {
  it("rate limits an admin creating accounts in bulk", async () => {
    let limited = false;
    for (let i = 0; i < 40 && !limited; i++) {
      limited = (await code(create(admin, { email: `bulk${i}@example.test`, name: `Bulk ${String.fromCharCode(97 + (i % 26))}${i}` }))) === "RATE_LIMITED";
    }
    expect(limited).toBe(true);
  });
});

it("a session row is never created by admin creation", async () => {
  await create(admin, { bypassEmailVerification: true });
  expect(await db.select().from(session)).toHaveLength(0);
});

it("the server action is wired through run('admin') and never passes a role", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync("app/actions/admin.ts", "utf8");
  const body = src.slice(src.indexOf("export async function createUserAction"));
  expect(body).toContain('run("admin"');
  expect(body).not.toMatch(/role/i);
});

describe("bypass needs the address confirmed", () => {
  it("refuses a bypass when the confirmation is missing or does not match, creating nothing", async () => {
    const noConfirm = { email: "typo@example.test", name: "Typo Person", password: "a temporary password 1", bypassEmailVerification: true };
    expect(await code(adminCreateUser(db, t.auth, admin, noConfirm))).toBe("VALIDATION");
    expect(await code(adminCreateUser(db, t.auth, admin, { ...noConfirm, confirmEmail: "tpyo@example.test" }))).toBe("VALIDATION");
    expect(await byEmail("typo@example.test")).toBeUndefined();
    expect(await code(adminCreateUser(db, t.auth, admin, { ...noConfirm, confirmEmail: " TYPO@example.test " }))).toBeUndefined();
  });
  it("does not require a confirmation when verification is not bypassed", async () => {
    expect(await code(create(admin))).toBeUndefined();
  });
});

describe("temporary password deadline", () => {
  it("is stored about 7 days out for admin-created accounts only", async () => {
    await create(admin);
    const row = await byEmail("new.person@example.test");
    const days = (row.temporaryPasswordExpiresAt!.getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(6.9);
    expect(days).toBeLessThanOrEqual(7);
    expect(member).toBeTruthy();
    expect((await db.select().from(user).where(eq(user.id, member.id)))[0].temporaryPasswordExpiresAt).toBeNull();
  });
});
