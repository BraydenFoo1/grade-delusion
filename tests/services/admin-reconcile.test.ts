import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { auditLog, user } from "@/lib/db/schema";
import type { Actor } from "@/lib/platform/actor";
import { AppError } from "@/lib/platform/errors";
import { RECONCILE_MAX_ROWS, reconcileAdminCreatedAccounts } from "@/lib/services/admin-reconcile";
import { recordAudit } from "@/lib/services/audit";
import { createTestDb, makeUser, resetDb, type TestDb } from "../helpers/db";

let db: TestDb;
let close: () => Promise<void>;
let admin: Actor, mod: Actor, member: Actor;

beforeAll(async () => ({ db, close } = await createTestDb()));
afterAll(async () => close());
beforeEach(async () => {
  await resetDb(db);
  admin = await makeUser(db, { name: "Admin", role: "admin", email: "admin@example.test" });
  mod = await makeUser(db, { name: "Mod", role: "moderator" });
  member = await makeUser(db, { name: "Member" });
});

const OLD = new Date(Date.now() - 3_600_000);
/** An account as adminCreateUser leaves it. */
async function tempAccount(name: string, over: Partial<typeof user.$inferInsert> = {}) {
  const a = await makeUser(db, { name, email: `${name.replace(/\W/g, "").toLowerCase()}@example.test` });
  await db.update(user).set({ mustChangePassword: true, temporaryPasswordExpiresAt: new Date(Date.now() + 1e8), createdAt: OLD, ...over }).where(eq(user.id, a.id));
  return a;
}
const audited = (a: Actor) => recordAudit(db, { actor: admin, action: "user.created_by_admin", targetType: "user", targetId: a.id, details: {} });
async function code(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    return e instanceof AppError ? e.code : `OTHER:${(e as Error).message}`;
  }
}

describe("what it flags", () => {
  it("passes a temporary-password account that has its audit record", async () => {
    await audited(await tempAccount("Matched"));
    expect((await reconcileAdminCreatedAccounts(db, admin)).total).toBe(0);
  });

  it("flags one with no audit record, and only the unmatched ones", async () => {
    await audited(await tempAccount("Matched"));
    const missing = await tempAccount("Missing", { emailVerified: false });
    const r = await reconcileAdminCreatedAccounts(db, admin);
    expect(r.total).toBe(1);
    expect(r.accounts[0]).toMatchObject({ id: missing.id, name: "Missing", emailVerified: false, temporaryPasswordExpired: false });
  });

  it("is not fooled by an audit record for a different account, action or target type", async () => {
    const a = await tempAccount("Mismatch");
    const other = await tempAccount("Other");
    await audited(other);
    await recordAudit(db, { actor: admin, action: "user.email_manually_verified", targetType: "user", targetId: a.id });
    await recordAudit(db, { actor: admin, action: "user.created_by_admin", targetType: "post", targetId: a.id });
    expect((await reconcileAdminCreatedAccounts(db, admin)).accounts.map((x) => x.id)).toEqual([a.id]);
  });

  it("reports an expired temporary password", async () => {
    await tempAccount("Stale", { temporaryPasswordExpiresAt: new Date(Date.now() - 1000) });
    expect((await reconcileAdminCreatedAccounts(db, admin)).accounts[0].temporaryPasswordExpired).toBe(true);
  });
});

describe("what it does not flag (false positives)", () => {
  it("ordinary sign-ups and staff-made members", async () => {
    await makeUser(db, { name: "Signed Up", email: "su@example.test", emailVerified: false });
    expect((await reconcileAdminCreatedAccounts(db, admin)).total).toBe(0);
  });

  it("accounts whose temporary password was already changed (not recognisable any more: a documented limit)", async () => {
    await tempAccount("Changed", { mustChangePassword: false, temporaryPasswordExpiresAt: null });
    expect((await reconcileAdminCreatedAccounts(db, admin)).total).toBe(0);
  });

  it("accounts so new that their audit record may still be on its way", async () => {
    await tempAccount("Fresh", { createdAt: new Date() });
    expect((await reconcileAdminCreatedAccounts(db, admin)).total).toBe(0);
    expect((await reconcileAdminCreatedAccounts(db, admin, Date.now() + 11 * 60_000)).total).toBe(1);
  });
});

describe("output and limits", () => {
  it("exposes no e-mail address, password or token", async () => {
    await tempAccount("Missing");
    const json = JSON.stringify(await reconcileAdminCreatedAccounts(db, admin));
    expect(json).not.toContain("example.test");
    expect(json).not.toMatch(/password"|token|email"/i);
  });

  it("caps the list but reports the true total", async () => {
    for (let i = 0; i < RECONCILE_MAX_ROWS + 2; i++) await tempAccount(`Bulk ${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}`);
    const r = await reconcileAdminCreatedAccounts(db, admin);
    expect(r.total).toBe(RECONCILE_MAX_ROWS + 2);
    expect(r.shown).toBe(RECONCILE_MAX_ROWS);
  });
});

describe("read-only", () => {
  it("changes no account and writes no audit row", async () => {
    const a = await tempAccount("Missing", { emailVerified: false });
    const snap = async () => JSON.stringify([await db.select().from(user).orderBy(user.id), await db.select().from(auditLog)]);
    const before = await snap();
    await reconcileAdminCreatedAccounts(db, admin);
    expect(await snap()).toBe(before);
    expect((await db.select().from(user).where(eq(user.id, a.id)))[0].emailVerified).toBe(false);
  });
});

describe("access", () => {
  it("refuses members, moderators and forged, demoted or suspended admins", async () => {
    await tempAccount("Missing");
    expect(await code(reconcileAdminCreatedAccounts(db, member))).toBe("FORBIDDEN");
    expect(await code(reconcileAdminCreatedAccounts(db, mod))).toBe("FORBIDDEN");
    expect(await code(reconcileAdminCreatedAccounts(db, { ...member, role: "admin" }))).toBe("FORBIDDEN");
    const a2 = await makeUser(db, { name: "Admin Two", role: "admin" });
    await db.update(user).set({ banned: true }).where(eq(user.id, a2.id));
    expect(await code(reconcileAdminCreatedAccounts(db, a2))).toBe("FORBIDDEN");
  });
});

describe("error handling", () => {
  it("propagates a database failure without a partial result", async () => {
    const broken = { ...db, select: () => { throw new Error("db down"); } } as never;
    // authorisation reads the user row first, so a broken connection must fail there, not return an empty report
    expect(await code(reconcileAdminCreatedAccounts(broken, admin))).toMatch(/^OTHER:/);
  });
});
