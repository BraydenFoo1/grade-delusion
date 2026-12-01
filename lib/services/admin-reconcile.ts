import { and, asc, eq, isNotNull, lt, sql } from "drizzle-orm";
import { auditLog, user } from "@/lib/db/schema";
import type { AppDb } from "@/lib/db/types";
import type { Actor } from "@/lib/platform/actor";
import { assertFreshAdmin } from "./admin-users";

/** An account this young may simply not have had its audit row written yet (the two writes are not one transaction). */
export const RECONCILE_GRACE_MS = 10 * 60 * 1000;
export const RECONCILE_MAX_ROWS = 100;

export type UnauditedAccount = {
  id: string;
  name: string; // the public display name; the e-mail address is deliberately not selected
  createdAt: Date;
  role: string;
  emailVerified: boolean;
  /** The temporary password's deadline has passed. */
  temporaryPasswordExpired: boolean;
};
export type ReconcileReport = { checkedAt: Date; total: number; shown: number; accounts: UnauditedAccount[] };

/**
 * Admin only, READ ONLY: list accounts that are still on an admin-issued temporary password (must_change_password) but have
 * no `user.created_by_admin` audit record naming them. Every admin-created account gets one of those, and ordinary sign-up
 * never sets must_change_password, so a match means the audit write was lost or the account was made some other way:
 * investigate by hand. This changes nothing: no account is deleted, disabled or verified, and no audit row is written.
 *
 * Limits: once the member changes their password, must_change_password clears and the account can no longer be recognised
 * as admin-created, so it falls out of this check. Accounts younger than RECONCILE_GRACE_MS are skipped so a creation that
 * is still in flight isn't flagged. At most RECONCILE_MAX_ROWS (oldest first) are returned; `total` is the full count.
 */
export async function reconcileAdminCreatedAccounts(db: AppDb, actor: Actor, now = Date.now()): Promise<ReconcileReport> {
  await assertFreshAdmin(db, actor);
  const flagged = and(
    eq(user.mustChangePassword, true),
    isNotNull(user.temporaryPasswordExpiresAt),
    lt(user.createdAt, new Date(now - RECONCILE_GRACE_MS)),
    sql`not exists (select 1 from ${auditLog} where ${auditLog.action} = 'user.created_by_admin' and ${auditLog.targetType} = 'user' and ${auditLog.targetId} = ${user.id})`,
  );
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(user).where(flagged);
  const rows = await db
    .select({
      id: user.id,
      name: user.name,
      createdAt: user.createdAt,
      role: user.role,
      emailVerified: user.emailVerified,
      expiresAt: user.temporaryPasswordExpiresAt,
    })
    .from(user)
    .where(flagged)
    .orderBy(asc(user.createdAt))
    .limit(RECONCILE_MAX_ROWS);
  const accounts = rows.map(({ expiresAt, ...r }) => ({ ...r, temporaryPasswordExpired: !!expiresAt && expiresAt.getTime() <= now }));
  return { checkedAt: new Date(now), total: n, shown: accounts.length, accounts };
}
