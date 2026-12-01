import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { auditLog, user, verification } from "@/lib/db/schema";
import type { Actor } from "@/lib/platform/actor";
import { AppError } from "@/lib/platform/errors";
import { adminVerifyUserEmail } from "@/lib/services/admin-users";
import { listAudit } from "@/lib/services/audit";
import { VERIFY_REASONS } from "@/lib/platform/verification-reasons";
import { createTestDb, makeUser, resetDb, type TestDb } from "../helpers/db";

let db: TestDb;
let close: () => Promise<void>;
let admin: Actor, admin2: Actor, mod: Actor, member: Actor, target: Actor;

beforeAll(async () => {
  ({ db, close } = await createTestDb());
});
afterAll(async () => close());
beforeEach(async () => {
  await resetDb(db);
  admin = await makeUser(db, { name: "Admin", role: "admin", email: "admin@example.test" });
  admin2 = await makeUser(db, { name: "Admin Two", role: "admin" });
  mod = await makeUser(db, { name: "Mod", role: "moderator" });
  member = await makeUser(db, { name: "Member" });
  target = await makeUser(db, { name: "Target Person", email: "target@example.test", emailVerified: false });
});

const input = (o: Record<string, unknown> = {}) => ({ userId: target.id, expectedEmail: "target@example.test", reason: "guardian_confirmed", confirm: true, ...o });
const verify = (actor: Actor, o: Record<string, unknown> = {}) => adminVerifyUserEmail(db, actor, input(o));
async function code(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    return e instanceof AppError ? e.code : `OTHER:${(e as Error).message}`;
  }
}
const row = async (id = target.id) => (await db.select().from(user).where(eq(user.id, id)))[0];
const events = () => db.select().from(auditLog).where(eq(auditLog.action, "user.email_manually_verified"));

describe("authorization", () => {
  it("rejects members and moderators; nothing changes", async () => {
    expect(await code(verify(member))).toBe("FORBIDDEN");
    expect(await code(verify(mod))).toBe("FORBIDDEN");
    expect((await row()).emailVerified).toBe(false);
    expect(await events()).toHaveLength(0);
  });

  it("trusts the database, not the actor object (forged, demoted, suspended, unverified admins)", async () => {
    expect(await code(verify({ ...member, role: "admin" }))).toBe("FORBIDDEN");
    await db.update(user).set({ banned: true }).where(eq(user.id, admin2.id));
    expect(await code(verify(admin2))).toBe("FORBIDDEN");
    const third = await makeUser(db, { name: "Third Admin", role: "admin" });
    await db.update(user).set({ emailVerified: false }).where(eq(user.id, third.id));
    expect(await code(verify(third))).toBe("FORBIDDEN");
    await db.update(user).set({ role: "user" }).where(eq(user.id, admin2.id)); // demoted after the request began
    expect(await code(verify({ ...admin2, banned: false }))).toBe("FORBIDDEN");
    expect((await row()).emailVerified).toBe(false);
  });
});

describe("what it does", () => {
  it("verifies exactly one column and leaves everything else as it was", async () => {
    await db.update(user).set({ banned: true, banReason: "spam", banExpires: null, bio: "hello", mustChangePassword: true, temporaryPasswordExpiresAt: new Date(Date.now() + 1e8) }).where(eq(user.id, target.id));
    const before = await row();
    await verify(admin);
    const after = await row();
    const { emailVerified: bv, updatedAt: bu, ...restBefore } = before;
    const { emailVerified: av, updatedAt: au, ...restAfter } = after;
    expect(bv).toBe(false);
    expect(av).toBe(true);
    expect(restAfter).toEqual(restBefore); // email, name, role, ban (not lifted), bio, temporary-password state, consent stamps
    expect(after.banned).toBe(true);
    expect(after.mustChangePassword).toBe(true);
    expect(bu && au).toBeTruthy();
  });

  it("is a conflict, not a second write, when already verified (and audits only the first)", async () => {
    await verify(admin);
    expect(await code(verify(admin))).toBe("CONFLICT");
    expect(await events()).toHaveLength(1);
  });

  it("concurrent requests: one succeeds, the rest conflict, one audit entry", async () => {
    const results = await Promise.all([1, 2, 3].map(() => code(verify(admin))));
    expect(results.filter((r) => r === undefined)).toHaveLength(1);
    expect(results.filter((r) => r === "CONFLICT")).toHaveLength(2);
    expect(await events()).toHaveLength(1);
  });

  it("refuses to verify the admin's own account", async () => {
    // Checked before (and independently of) the "ordinary users only" rule, with its own message.
    const err = await adminVerifyUserEmail(db, admin, { userId: admin.id, expectedEmail: "admin@example.test", reason: "other", note: "myself", confirm: true }).catch((e) => e);
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe("FORBIDDEN");
    expect((err as AppError).message).toBe("You can't verify your own account.");
  });

  it("only verifies ordinary users: moderators and admins are refused", async () => {
    for (const staff of [mod, admin2]) {
      await db.update(user).set({ emailVerified: false }).where(eq(user.id, staff.id));
      const email = (await row(staff.id)).email;
      expect(await code(adminVerifyUserEmail(db, admin, { userId: staff.id, expectedEmail: email, reason: "other", note: "needs access", confirm: true }))).toBe("FORBIDDEN");
      expect((await row(staff.id)).emailVerified).toBe(false);
    }
  });

  it("works on a banned user without lifting the ban", async () => {
    await db.update(user).set({ banned: true, banReason: "spam" }).where(eq(user.id, target.id));
    await verify(admin);
    const r = await row();
    expect(r.emailVerified).toBe(true);
    expect(r.banned).toBe(true);
    expect(r.banReason).toBe("spam");
  });

  it("404s for an unknown user", async () => {
    expect(await code(verify(admin, { userId: "does-not-exist" }))).toBe("NOT_FOUND");
  });

  it("refuses when the e-mail the admin confirmed is not the account's e-mail", async () => {
    expect(await code(verify(admin, { expectedEmail: "someone.else@example.test" }))).toBe("CONFLICT");
    expect((await row()).emailVerified).toBe(false);
  });
});

describe("strict input", () => {
  it("rejects missing confirmation, bad reasons and unknown keys", async () => {
    for (const bad of [
      { confirm: false },
      { confirm: undefined },
      { reason: "no" },
      { reason: "x".repeat(201) },
      { reason: "   " },
      { reason: "Confirmed by phone with their parent" }, // free text is no longer a reason
      { reason: "OTHER" },
      { reason: undefined },
      { reason: "guardian_confirmed", note: "a note without 'other'" },
      { reason: "other" },
      { reason: "other", note: "no" },
      { reason: "other", note: "x".repeat(101) },
      { reason: "other", note: "mail me at sam@example.com" },
      { reason: "other", note: "see https://example.com/doc" },
      { reason: "other", note: "call 9123 4567 about it" },
      { userId: "bad id!" },
      { role: "admin" },
      { emailVerified: true },
      { expectedEmail: "not an email" },
    ]) {
      expect(await code(verify(admin, bad)), JSON.stringify(bad)).toBe("VALIDATION");
    }
    expect((await row()).emailVerified).toBe(false);
    expect(await events()).toHaveLength(0);
  });
});

describe("stale verification records", () => {
  it("deletes stored records keyed by this e-mail, keeps reset tokens and other people's records", async () => {
    const exp = new Date(Date.now() + 1e7);
    await db.insert(verification).values([
      { id: "v1", identifier: "target@example.test", value: "x", expiresAt: exp },
      { id: "v2", identifier: "reset-password:abc", value: target.id, expiresAt: exp },
      { id: "v3", identifier: "someone@example.test", value: "y", expiresAt: exp },
    ]);
    await verify(admin);
    const left = (await db.select().from(verification)).map((v) => v.id).sort();
    expect(left).toEqual(["v2", "v3"]);
  });
});

describe("audit", () => {
  it("records actor and target with roles, previous state, reason and time; no e-mail or secrets", async () => {
    await verify(admin);
    const [e] = await events();
    expect(e.actorId).toBe(admin.id);
    expect(e.actorRole).toBe("admin");
    expect(e.targetType).toBe("user");
    expect(e.targetId).toBe(target.id);
    expect(e.details).toMatchObject({ previouslyVerified: false, targetRole: "user", reason: "guardian_confirmed" });
    expect(Number.isNaN(Date.parse((e.details as { verifiedAt: string }).verifiedAt))).toBe(false);
    expect(JSON.stringify(e)).not.toContain("example.test");
  });

  it("is filterable in the admin audit list", async () => {
    await verify(admin);
    const { rows } = await listAudit(db, admin, { action: "user.email_manually_verified" });
    expect(rows).toHaveLength(1);
  });

  it("refused attempts leave no audit entry", async () => {
    await code(verify(member));
    await code(verify(admin, { reason: "no" }));
    expect(await events()).toHaveLength(0);
  });
});

describe("abuse limits", () => {
  it("rate limits repeated attempts by one admin", async () => {
    let limited = false;
    for (let i = 0; i < 40 && !limited; i++) {
      const t = await makeUser(db, { name: `Pending ${String.fromCharCode(97 + (i % 26))}${i}`, email: `p${i}@example.test`, emailVerified: false });
      limited = (await code(adminVerifyUserEmail(db, admin, { userId: t.id, expectedEmail: `p${i}@example.test`, reason: "mail_not_arriving", confirm: true }))) === "RATE_LIMITED";
    }
    expect(limited).toBe(true);
  });
});

describe("reason categories", () => {
  it("accepts every listed category (Other needs a note) and records the category, not free text", async () => {
    for (const r of VERIFY_REASONS) {
      const t = await makeUser(db, { name: `Pending ${r.key.replace(/_/g, " ")}`.slice(0, 30), email: `${r.key}@example.test`, emailVerified: false });
      const extra = r.key === "other" ? { note: "  Parent   wrote to the school  " } : {};
      await adminVerifyUserEmail(db, admin, { userId: t.id, expectedEmail: `${r.key}@example.test`, reason: r.key, ...extra, confirm: true });
      expect((await row(t.id)).emailVerified).toBe(true);
    }
    const rows = await events();
    expect(rows).toHaveLength(VERIFY_REASONS.length);
    const other = rows.find((e) => (e.details as { reason: string }).reason === "other")!;
    expect(other.details).toMatchObject({ note: "Parent wrote to the school" }); // normalised
    for (const e of rows.filter((e) => e !== other)) expect(e.details).not.toHaveProperty("note");
  });
});

describe("transactional failure", () => {
  it("rolls the verification back when the audit row cannot be written", async () => {
    const exp = new Date(Date.now() + 1e7);
    await db.insert(verification).values({ id: "v1", identifier: "target@example.test", value: "x", expiresAt: exp });
    await db.execute(sql`create function fail_verify_audit() returns trigger language plpgsql as $$ begin if new.action = 'user.email_manually_verified' then raise exception 'boom'; end if; return new; end $$`);
    await db.execute(sql`create trigger fail_verify_audit before insert on audit_log for each row execute function fail_verify_audit()`);
    try {
      expect(await code(verify(admin))).toMatch(/^OTHER:/);
    } finally {
      await db.execute(sql`drop trigger fail_verify_audit on audit_log`);
      await db.execute(sql`drop function fail_verify_audit()`);
    }
    expect((await row()).emailVerified).toBe(false);
    expect((await db.select().from(verification)).map((v) => v.id)).toEqual(["v1"]);
    expect(await events()).toHaveLength(0);
  });
});
