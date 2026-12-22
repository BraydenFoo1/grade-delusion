// Public sign-up, in two steps, so that nobody can register an address and then hold its password.
//
//  1. startSignUp: someone submits a display name + e-mail address. A PENDING account is created: a user row with
//     NO credential (there is no password anywhere, not even a random one), unverified, with no consent recorded.
//     A single-use completion link is e-mailed to the address. Submitting again for a pending address never changes the
//     pending details (name included); it only e-mails another link. The caller always sees the same response.
//  2. completeSignUp: whoever opens the link (the mailbox owner, on any device) chooses a password, confirms they are 13+
//     and accept the Terms and Privacy Policy, and may correct the display name. Only THEN does the account get a password,
//     become verified and have its consent recorded (with the policy version, in the append-only audit log). No session is
//     created here: completeSignUpAction signs them in afterwards, through Better Auth, with the password they just chose.
//  2b. rejectSignUp: or they say they didn't create it. The pending row and every link for it are deleted.
//
// Completion tokens are purpose-bound: a random 256-bit value, stored only as a SHA-256 hash under the identifier
// `complete-signup:<hash>`, which Better Auth never reads (its reset links use `reset-password:<token>`), so a completion
// token can't be used as a password-reset token or the other way round. They are single-use (deleted in the same
// transaction that completes the account), expire after 24 hours, and are only ever consumed by the POST in
// completeSignUp: opening the link (what an e-mail scanner or link preview does) reads nothing and changes nothing.

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, eq, like, sql } from "drizzle-orm";
import type { Auth } from "@/lib/auth/create";
import { account, user, verification } from "@/lib/db/schema";
import type { AppDb, Db } from "@/lib/db/types";
import { completeSignUpEmail, existingAccountEmail, type Mail } from "@/lib/email/templates";
import { AppError } from "@/lib/platform/errors";
import { completeSignUpInput, parse, rejectSignUpInput } from "@/lib/platform/validation";
import { legal } from "@/lib/site";
import { recordAudit } from "./audit";
import { assertRateLimit } from "./rate-limit";
import { assertNameAllowed } from "./users";

export const COMPLETION_TTL_MS = 24 * 3600 * 1000;
const PREFIX = "complete-signup:";
const tokenId = (token: string) => `${PREFIX}${createHash("sha256").update(token).digest("hex")}`;

/** One message for every way a link can be unusable (unknown, expired, already used, account no longer pending): it reveals nothing. */
export const LINK_UNUSABLE = "This link has expired or was already used. Sign up again with the same address and we'll send a new one.";

export type SignUpDeps = { sendMail: (mail: Mail) => void | Promise<void>; baseURL: string };

/**
 * A PENDING sign-up: never verified, not admin-created, and with no credential (so nobody holds a password for it).
 * Two plain queries on purpose: a correlated sub-select inside a single-table select renders its column references
 * unqualified, which silently compares the wrong columns (a regression test pins this: legacy accounts are NOT pending).
 */
export async function isPendingSignUp(db: Db, userId: string): Promise<boolean> {
  const [row] = await db.select({ emailVerified: user.emailVerified, mustChange: user.mustChangePassword }).from(user).where(eq(user.id, userId)).limit(1);
  if (!row || row.emailVerified || row.mustChange) return false;
  const credentials = await db.select({ id: account.id }).from(account).where(and(eq(account.userId, userId), eq(account.providerId, "credential"))).limit(1);
  return credentials.length === 0;
}

/** Store a fresh single-use completion token for `userId` and return the plain token (only ever e-mailed, never stored). */
export async function issueCompletionToken(db: Db, userId: string, now = Date.now()): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await db.insert(verification).values({ id: randomUUID(), identifier: tokenId(token), value: userId, expiresAt: new Date(now + COMPLETION_TTL_MS) });
  return token;
}

/** Issue a token and e-mail the link. The link opens a page (GET changes nothing); the token is consumed by the form's POST. */
export async function sendCompletionLink(db: Db, deps: SignUpDeps, userId: string, email: string): Promise<void> {
  const token = await issueCompletionToken(db, userId);
  await deps.sendMail(completeSignUpEmail({ to: email, url: `${deps.baseURL}/complete-sign-up?token=${token}` }));
}

function isUniqueViolation(err: unknown): boolean {
  for (let e = err as { code?: string; cause?: unknown } | undefined, i = 0; e && i < 5; e = e.cause as typeof e, i++) if (e.code === "23505") return true;
  return false;
}

/**
 * Step 1. Never reveals which case applied: the caller gets the same result for a new address, a pending one, and an
 * address that already has an account (whose owner gets an e-mail instead).
 */
export async function startSignUp(db: AppDb, auth: Auth, input: { name: string; email: string }, deps: SignUpDeps): Promise<void> {
  const email = input.email.trim().toLowerCase();
  const find = async () =>
    (await db.select({ id: user.id, name: user.name }).from(user).where(sql`lower(${user.email}) = ${email}`).limit(1))[0];

  let existing = await find();
  if (!existing) {
    try {
      // Through Better Auth's own adapter, so its user-creation hook (name rules, lower-cased e-mail) runs. Explicit nulls:
      // no age or Terms declaration is recorded for this person yet, and no credential row is created at all.
      const adapter = (await auth.$context).internalAdapter as unknown as { createUser(user: Record<string, unknown>): Promise<{ id: string }> };
      const created = await adapter.createUser({ email, name: input.name, emailVerified: false, ageConfirmedAt: null, termsAcceptedAt: null });
      await sendCompletionLink(db, deps, created.id, email);
      return;
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      existing = await find(); // lost a race with another request for the same address: treat it as already there
      if (!existing) throw err;
    }
  }

  if (await isPendingSignUp(db, existing.id)) {
    // Repeated registration: the pending details (the display name above all) are NOT touched. Just another link.
    await sendCompletionLink(db, deps, existing.id, email);
    return;
  }
  await deps.sendMail(existingAccountEmail({ to: email, name: existing.name, signInUrl: `${deps.baseURL}/sign-in` }));
}

/** Read-only look at a link, for the page that renders the form: the display name to pre-fill, or null. Consumes nothing. */
export async function peekCompletionLink(db: Db, token: unknown): Promise<{ name: string } | null> {
  if (typeof token !== "string" || token.length < 20 || token.length > 200) return null;
  const [row] = await db
    .select({ userId: verification.value })
    .from(verification)
    .where(and(eq(verification.identifier, tokenId(token)), sql`${verification.expiresAt} > now()`))
    .limit(1);
  if (!row || !(await isPendingSignUp(db, row.userId))) return null;
  const [u] = await db.select({ name: user.name }).from(user).where(eq(user.id, row.userId)).limit(1);
  return u ? { name: u.name } : null;
}

const unusable = () => new AppError("NOT_FOUND", LINK_UNUSABLE, { fieldErrors: { token: LINK_UNUSABLE } });

/** Per link and per hour, however many callers: a guessing attack on a 256-bit token is hopeless, this just bounds the load. */
const assertLinkRate = (db: Db, id: string) => assertRateLimit(db, `complete-link:${id.slice(PREFIX.length, PREFIX.length + 32)}`, 10, 3600, "Finishing sign-up");

/**
 * Inside a transaction: lock the pending account behind a link, then use up EVERY link for it. Returns the account id, or throws
 * the neutral "unusable" error (rolling back). The user row is locked first, always, so two different links for one account
 * (repeated registration) queue up instead of deadlocking, and exactly one submission, completion or rejection, can win.
 */
async function claimPending(tx: Db, id: string): Promise<string> {
  const live = and(eq(verification.identifier, id), sql`${verification.expiresAt} > now()`);
  const [link] = await tx.select({ userId: verification.value }).from(verification).where(live).limit(1);
  if (!link) throw unusable();
  await tx.select({ id: user.id }).from(user).where(eq(user.id, link.userId)).for("update");
  const consumed = await tx.delete(verification).where(live).returning({ id: verification.id });
  if (consumed.length !== 1 || !(await isPendingSignUp(tx, link.userId))) throw unusable(); // used, rejected or expired meanwhile
  await tx.delete(verification).where(and(like(verification.identifier, `${PREFIX}%`), eq(verification.value, link.userId)));
  return link.userId;
}

/**
 * Step 2. Every check that can fail on the person's side (unticked boxes, weak password, a name the rules refuse) happens
 * BEFORE the link is consumed, so a mistake never costs them the link. Then, in ONE transaction: consume the token, re-check
 * the account is still pending, add the credential, verify the address, record consent, write the audit row.
 * Does not create a session. The e-mail address is returned for the caller to sign in with; it is never sent to the browser.
 */
export async function completeSignUp(db: AppDb, auth: Auth, input: unknown): Promise<{ id: string; email: string }> {
  const data = parse(completeSignUpInput, input);
  const id = tokenId(data.token);
  await assertLinkRate(db, id);
  if (!(await peekCompletionLink(db, data.token))) throw unusable();
  await assertNameAllowed(db, data.name);
  const hash = await (await auth.$context).password.hash(data.password);

  return db.transaction(async (tx) => {
    const userId = await claimPending(tx, id);
    const now = new Date();
    await tx.insert(account).values({ id: randomUUID(), accountId: userId, providerId: "credential", userId, password: hash });
    const [done] = await tx
      .update(user)
      .set({ name: data.name, emailVerified: true, ageConfirmedAt: now, termsAcceptedAt: now })
      .where(eq(user.id, userId))
      .returning({ email: user.email });
    await recordAudit(tx, {
      action: "account.signup_completed",
      targetType: "user",
      targetId: userId,
      details: { via: "signup-link", ageConfirmed: true, termsVersion: legal.version, privacyVersion: legal.version },
    });
    return { id: userId, email: done.email };
  });
}

/**
 * Step 2b: "I didn't create this account". Deletes the pending account and every link for it. claimPending guarantees the row is
 * still pending (unverified, no credential, not admin-created), so a real account can never be deleted through here, whatever
 * link is presented. The address is then simply unregistered again. The audit row holds the id only.
 */
export async function rejectSignUp(db: AppDb, input: unknown): Promise<void> {
  const { token } = parse(rejectSignUpInput, input);
  const id = tokenId(token);
  await assertLinkRate(db, id);
  await db.transaction(async (tx) => {
    const userId = await claimPending(tx, id);
    await tx.delete(user).where(eq(user.id, userId));
    await recordAudit(tx, { action: "account.signup_rejected", targetType: "user", targetId: userId, details: { via: "signup-link" } });
  });
}
