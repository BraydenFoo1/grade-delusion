import { and, eq, sql } from "drizzle-orm";
import { APIError } from "better-auth/api";
import { z } from "zod";
import type { Auth } from "@/lib/auth/create";
import { account, user, verification } from "@/lib/db/schema";
import type { AppDb } from "@/lib/db/types";
import { assertAdmin, type Actor } from "@/lib/platform/actor";
import { toRole } from "@/lib/platform/constants";
import { AppError } from "@/lib/platform/errors";
import { USER_ID_PATTERN } from "@/lib/platform/ids";
import { VERIFY_NOTE_MAX, VERIFY_NOTE_MIN, VERIFY_REASON_KEYS, noteLooksIdentifying } from "@/lib/platform/verification-reasons";
import { normalizeLine } from "@/lib/platform/text";
import { displayName, parse, password } from "@/lib/platform/validation";
import { recordAudit } from "./audit";
import { assertRateLimit } from "./rate-limit";
import { assertNameAllowed } from "./users";

const emailField = z
  .string({ error: "Enter an e-mail address." })
  .transform((v) => v.trim().toLowerCase())
  .pipe(z.email("Enter a valid e-mail address.").max(254, "That e-mail address is too long."));

// Deliberately no `role` key: strict() rejects it, so a privileged role can't even be asked for.
export const adminCreateUserInput = z
  .object({
    // Same normalisation and checks as public sign-up (signUpInput).
    email: emailField,
    name: displayName,
    password,
    bypassEmailVerification: z.boolean().default(false),
    /** The address typed a second time. Required (and must match) when verification is bypassed: a typo would otherwise
     *  mark somebody else's mailbox as verified. */
    confirmEmail: emailField.optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.bypassEmailVerification && v.confirmEmail !== v.email) {
      ctx.addIssue({ code: "custom", path: ["confirmEmail"], message: "Type the e-mail address again exactly to skip verification." });
    }
  });

/**
 * Take back the account this call created. Deliberately narrow: the id Better Auth returned to us, and the row must
 * still look exactly as it was made (that address, ordinary role, still on its temporary password, no personal
 * declarations, never signed in). Anything else means someone has since used it, so it is left alone. Returns whether
 * a row was removed; never throws (a failed removal is reported as "not removed").
 */
async function removeJustCreated(db: AppDb, id: string, email: string): Promise<boolean> {
  try {
    const gone = await db
      .delete(user)
      .where(
        and(
          eq(user.id, id),
          eq(user.email, email),
          eq(user.role, "user"),
          eq(user.mustChangePassword, true),
          sql`${user.ageConfirmedAt} is null and ${user.termsAcceptedAt} is null`,
          sql`not exists (select 1 from session where session.user_id = ${user.id})`,
        ),
      )
      .returning({ id: user.id });
    return gone.length === 1;
  } catch {
    return false;
  }
}

/** An admin-issued temporary password stops working after this long. Reset-by-e-mail still recovers the account. */
export const TEMP_PASSWORD_TTL_MS = 7 * 24 * 3600 * 1000;

/** Shared by account creation and manual verification so a compromised admin can't mint verified accounts in bulk. */
const ADMIN_GRANT_LIMIT = { key: (id: string) => `admin-verified-accounts:${id}`, max: 20, windowSec: 3600 };

/**
 * Authorise against the DATABASE: the actor object was read at the start of the request and may be stale or forged.
 * Throws unless the acting user is, right now, a verified, unsuspended admin.
 */
export async function assertFreshAdmin(db: AppDb, actor: Actor): Promise<void> {
  assertAdmin(actor);
  const [fresh] = await db
    .select({ role: user.role, emailVerified: user.emailVerified, banned: user.banned, banExpires: user.banExpires })
    .from(user)
    .where(eq(user.id, actor.id))
    .limit(1);
  if (!fresh) throw new AppError("FORBIDDEN", "Only admins can do that.");
  assertAdmin({ ...actor, role: toRole(fresh.role), emailVerified: fresh.emailVerified, banned: fresh.banned, banExpires: fresh.banExpires });
}

/** Postgres unique_violation (23505), however many wrappers (drizzle, Better Auth) the driver error is inside. */
function isUniqueViolation(err: unknown): boolean {
  for (let e = err as { code?: string; cause?: unknown } | undefined, i = 0; e && i < 5; e = e.cause as typeof e, i++) {
    if (e.code === "23505") return true;
  }
  return false;
}

/**
 * Admin only: create an ordinary account.
 *  - Authorised against the DATABASE row of the acting user (never the role on the actor object).
 *  - Role is always "user". The password is hashed by Better Auth and is temporary (mustChangePassword, 7-day deadline).
 *  - bypassEmailVerification=true (with the address typed twice) creates the account verified and sends no e-mail;
 *    otherwise the normal verification e-mail is sent and sign-in stays blocked until the link is used.
 *  - Better Auth's HTTP /admin/create-user stays disabled; this server-side call is the only way in.
 */
export async function adminCreateUser(db: AppDb, auth: Auth, actor: Actor, input: unknown): Promise<{ id: string }> {
  await assertFreshAdmin(db, actor);

  const data = parse(adminCreateUserInput, input);
  await assertRateLimit(db, ADMIN_GRANT_LIMIT.key(actor.id), ADMIN_GRANT_LIMIT.max, ADMIN_GRANT_LIMIT.windowSec, "Creating or verifying accounts");
  await assertNameAllowed(db, data.name);

  const duplicate = new AppError("CONFLICT", "An account with that e-mail address already exists.", { fieldErrors: { email: "Already in use." } });
  const [existing] = await db.select({ id: user.id }).from(user).where(sql`lower(${user.email}) = ${data.email}`).limit(1);
  if (existing) throw duplicate;

  let created: { id: string };
  try {
    // No headers/request: Better Auth does no session check here; authorisation is the checks above.
    const res = await auth.api.createUser({
      body: {
        email: data.email,
        name: data.name,
        password: data.password,
        role: "user",
        data: {
          emailVerified: data.bypassEmailVerification,
          mustChangePassword: true,
          temporaryPasswordExpiresAt: new Date(Date.now() + TEMP_PASSWORD_TTL_MS),
          // An admin can't declare someone's age or acceptance of the Terms: explicit nulls (the only way to leave them
          // empty, see the user-creation hook). The person confirms both themselves on first sign-in (confirmConsent).
          ageConfirmedAt: null,
          termsAcceptedAt: null,
        },
      },
    });
    created = res.user;
  } catch (err) {
    if (err instanceof APIError && err.statusCode === 400) throw duplicate;
    if (isUniqueViolation(err)) throw duplicate; // lost a race with another request for the same address
    // Better Auth writes the user row and then the credential row, so a failure in between can leave a half-made
    // account. We were never handed its id, so we cannot tell it from a concurrent request's row: nothing is deleted.
    console.error("[admin-create] account creation failed part-way; nothing was removed, check Admin > Users for a half-made account");
    throw err;
  }

  try {
    await recordAudit(db, {
      actor,
      action: "user.created_by_admin",
      targetType: "user",
      targetId: created.id,
      details: { emailVerificationBypassed: data.bypassEmailVerification, mustChangePassword: true, personalConsentPending: true, createdAt: new Date().toISOString() },
    });
  } catch (auditErr) {
    // An account an admin created must never exist without its audit record. Better Auth uses its own connection, so
    // the two writes can't share a transaction; instead the account is taken back out, but only if it is still
    // exactly what this call made.
    const removed = await removeJustCreated(db, created.id, data.email);
    console.error(removed ? "[admin-create] audit write failed; new account removed" : "[admin-create] audit write failed; account NOT removed (it no longer matches what was created, check Admin > Users)");
    throw auditErr;
  }

  if (!data.bypassEmailVerification) {
    await auth.api.sendVerificationEmail({ body: { email: data.email, callbackURL: "/sign-in?notice=verified" } });
  }
  return { id: created.id };
}

export const verifyEmailInput = z
  .object({
    userId: z.string().regex(USER_ID_PATTERN, "That doesn't look like a valid user id."),
    /** The address the admin was shown and confirmed; must still be the account's address. */
    expectedEmail: emailField,
    /** One of a fixed list: free text is not accepted here, so the audit log can't collect personal details. */
    reason: z.enum(VERIFY_REASON_KEYS, { error: "Choose a reason from the list." }),
    /** Only for "other": a short factual note, never contact details or identifiers. */
    note: z.string().transform(normalizeLine).optional(),
    confirm: z.literal(true, { error: "Confirm that you want to skip e-mail verification." }),
  })
  .strict()
  .superRefine((v, ctx) => {
    const note = v.note ?? "";
    if (v.reason !== "other") {
      if (note) ctx.addIssue({ code: "custom", path: ["note"], message: "A note is only for the “Other” reason." });
      return;
    }
    if (note.length < VERIFY_NOTE_MIN) ctx.addIssue({ code: "custom", path: ["note"], message: "Add a short note for “Other”." });
    else if (note.length > VERIFY_NOTE_MAX) ctx.addIssue({ code: "custom", path: ["note"], message: `Keep the note under ${VERIFY_NOTE_MAX} characters.` });
    else if (noteLooksIdentifying(note)) ctx.addIssue({ code: "custom", path: ["note"], message: "Remove e-mail addresses, links and numbers from the note." });
  });

/**
 * Admin only: mark an EXISTING ordinary user's e-mail address as verified without proof of ownership.
 *  - Re-checks the acting admin in the database. Never your own account. Ordinary users only (staff go through the role flow).
 *  - Bans, role, temporary-password state and e-mail are untouched, and an admin-created member keeps their temporary password.
 *  - A SELF-REGISTERED account loses any password (and 13+/Terms ticks) given before the address was ever proven: whoever typed
 *    them may not own the mailbox, and verifying must not switch them on. The owner chooses a password with "Forgot password".
 *  - Already verified => CONFLICT (nothing written, nothing audited). Compare-and-set, so concurrent calls write once.
 *  - The update, the removal of stored records keyed by that address and the audit row share one transaction.
 *  - Stateless verification links already e-mailed (signed tokens) can't be recalled; using one later changes nothing.
 */
export async function adminVerifyUserEmail(db: AppDb, actor: Actor, input: unknown): Promise<void> {
  await assertFreshAdmin(db, actor);
  const data = parse(verifyEmailInput, input);
  await assertRateLimit(db, ADMIN_GRANT_LIMIT.key(actor.id), ADMIN_GRANT_LIMIT.max, ADMIN_GRANT_LIMIT.windowSec, "Creating or verifying accounts");
  if (data.userId === actor.id) throw new AppError("FORBIDDEN", "You can't verify your own account.");

  await db.transaction(async (tx) => {
    const [target] = await tx
      .select({ id: user.id, email: user.email, role: user.role, emailVerified: user.emailVerified, adminCreated: user.mustChangePassword })
      .from(user)
      .where(eq(user.id, data.userId))
      .for("update")
      .limit(1);
    if (!target) throw new AppError("NOT_FOUND", "We couldn't find that user.");
    const role = toRole(target.role);
    if (role !== "user") throw new AppError("FORBIDDEN", "Only ordinary member accounts can be verified manually. Staff addresses must be verified by e-mail.");
    if (target.email.toLowerCase() !== data.expectedEmail) throw new AppError("CONFLICT", "That account's e-mail address isn't the one you confirmed. Reload the page and check it again.");
    if (target.emailVerified) throw new AppError("CONFLICT", "That e-mail address is already verified.");

    const updated = await tx.update(user).set({ emailVerified: true, ...(target.adminCreated ? {} : { ageConfirmedAt: null, termsAcceptedAt: null }) }).where(and(eq(user.id, target.id), eq(user.emailVerified, false))).returning({ id: user.id });
    if (updated.length !== 1) throw new AppError("CONFLICT", "That e-mail address is already verified.");
    if (!target.adminCreated) await tx.delete(account).where(and(eq(account.userId, target.id), eq(account.providerId, "credential")));
    await tx.delete(verification).where(eq(verification.identifier, target.email.toLowerCase()));
    await recordAudit(tx, {
      actor,
      action: "user.email_manually_verified",
      targetType: "user",
      targetId: target.id,
      details: { previouslyVerified: false, targetRole: role, reason: data.reason, ...(data.reason === "other" ? { note: data.note } : {}), verifiedAt: new Date().toISOString() },
    });
  });
}
