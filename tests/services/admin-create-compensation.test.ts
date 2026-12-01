// If the audit write fails after Better Auth created the account, the new account is removed again: an account that an
// admin created must never exist without its audit record. The removal is deliberately narrow (see adminCreateUser):
// only the row this call just created, and only while it is still exactly what this call made.
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Auth } from "@/lib/auth/create";
import { account, auditLog, session, user } from "@/lib/db/schema";
import type { Actor } from "@/lib/platform/actor";
import { adminCreateUser } from "@/lib/services/admin-users";
import { createTestAuth } from "../helpers/auth";
import { createTestDb, makeUser, resetDb, type TestDb } from "../helpers/db";

let db: TestDb;
let close: () => Promise<void>;
let t: ReturnType<typeof createTestAuth>;
let admin: Actor;
let logged: string[];

beforeAll(async () => {
  ({ db, close } = await createTestDb());
});
afterAll(async () => close());
beforeEach(async () => {
  await resetDb(db);
  t = createTestAuth(db);
  admin = await makeUser(db, { name: "Admin", role: "admin" });
  logged = [];
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void logged.push(a.map(String).join(" ")));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await db.execute(sql`drop trigger if exists fail_admin_audit on audit_log`);
  await db.execute(sql`drop function if exists fail_admin_audit()`);
});

const input = (o: Record<string, unknown> = {}) => ({ email: "comp@example.test", name: "Comp Person", password: "a temporary password 1", bypassEmailVerification: false, ...o });
/** Make exactly the admin-creation audit insert fail, the way a database fault would. */
const breakAuditWrites = async () => {
  await db.execute(sql`create function fail_admin_audit() returns trigger as $$ begin if new.action = 'user.created_by_admin' then raise exception 'simulated audit failure'; end if; return new; end $$ language plpgsql`);
  await db.execute(sql`create trigger fail_admin_audit before insert on audit_log for each row execute function fail_admin_audit()`);
};
const byEmail = async (e: string) => (await db.select().from(user).where(eq(user.email, e)))[0];
const outcome = (p: Promise<unknown>) => p.then(() => "ok", (e: Error) => e.message);

describe("audit write fails after the account was created", () => {
  it("removes the account (user, credential, sessions), sends nothing, and surfaces the failure", async () => {
    await breakAuditWrites();
    const res = await outcome(adminCreateUser(db, t.auth, admin, input()));
    expect(res).not.toBe("ok");
    expect(await byEmail("comp@example.test")).toBeUndefined();
    expect(await db.select().from(account)).toHaveLength(0);
    expect(await db.select().from(session)).toHaveLength(0);
    expect(t.mails).toHaveLength(0); // no verification e-mail for an account that no longer exists
    expect(await db.select().from(auditLog).where(eq(auditLog.action, "user.created_by_admin"))).toHaveLength(0);
    expect(logged.join("\n")).toContain("[admin-create] audit write failed; new account removed");
    expect(logged.join("\n")).not.toContain("comp@example.test");
    expect(logged.join("\n")).not.toContain("a temporary password 1");
  });

  it("the same address can be created again once the fault is gone (nothing is left blocking it)", async () => {
    await breakAuditWrites();
    await outcome(adminCreateUser(db, t.auth, admin, input()));
    await db.execute(sql`drop trigger fail_admin_audit on audit_log`);
    await adminCreateUser(db, t.auth, admin, input());
    expect((await byEmail("comp@example.test")).role).toBe("user");
    expect(await db.select().from(auditLog).where(eq(auditLog.action, "user.created_by_admin"))).toHaveLength(1);
  });

  it("works for the bypass path too", async () => {
    await breakAuditWrites();
    await outcome(adminCreateUser(db, t.auth, admin, input({ bypassEmailVerification: true, confirmEmail: "comp@example.test" })));
    expect(await byEmail("comp@example.test")).toBeUndefined();
  });
});

describe("ownership is certain or nothing is deleted", () => {
  const fakeAuth = (impl: () => Promise<unknown>) => ({ api: { createUser: impl, sendVerificationEmail: async () => undefined } }) as unknown as Auth;

  it("never deletes an account that is not exactly what this call created (id returned for someone else's row)", async () => {
    const victim = await makeUser(db, { name: "Existing Member", email: "existing@example.test" });
    await breakAuditWrites();
    const auth = fakeAuth(async () => ({ user: { id: victim.id } })); // a confused return value: must not cost anyone an account
    const res = await outcome(adminCreateUser(db, auth, admin, input()));
    expect(res).not.toBe("ok");
    expect(await byEmail("existing@example.test")).toBeDefined();
    expect(logged.join("\n")).toContain("[admin-create] audit write failed; account NOT removed");
  });

  it("does not remove an account that has since been promoted or given a session (no longer what we made)", async () => {
    await breakAuditWrites();
    const real = t.auth.api.createUser.bind(t.auth.api);
    const auth = {
      api: {
        sendVerificationEmail: t.auth.api.sendVerificationEmail,
        createUser: async (args: Parameters<typeof real>[0]) => {
          const out = await real(args);
          await db.update(user).set({ mustChangePassword: false, temporaryPasswordExpiresAt: null }).where(eq(user.id, out.user.id)); // the user got on with it
          return out;
        },
      },
    } as unknown as Auth;
    await outcome(adminCreateUser(db, auth, admin, input()));
    expect(await byEmail("comp@example.test")).toBeDefined();
    expect(logged.join("\n")).toContain("account NOT removed");
  });

  it("does not guess when createUser itself throws: a half-created row is left alone and reported", async () => {
    // Better Auth writes the user row, then the credential row. If the second step throws we hold no id, so we cannot
    // tell this call's row from a concurrent request's: nothing is deleted.
    const auth = fakeAuth(async () => {
      await makeUser(db, { name: "Half Made", email: "comp@example.test" });
      throw new Error("link account failed");
    });
    const res = await outcome(adminCreateUser(db, auth, admin, input()));
    expect(res).toContain("link account failed");
    expect(await byEmail("comp@example.test")).toBeDefined();
    expect(logged.join("\n")).toContain("[admin-create] account creation failed part-way");
  });

  it("a successful creation is untouched by all of this", async () => {
    await adminCreateUser(db, t.auth, admin, input());
    expect(await byEmail("comp@example.test")).toBeDefined();
    expect(logged.join("\n")).not.toContain("[admin-create]");
  });
});
