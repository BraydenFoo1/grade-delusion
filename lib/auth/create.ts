// Better Auth configuration. A factory (not a module-level singleton) so tests can build the real
// thing against an in-memory database with a capturing mailer.
//
// Security posture, in one place:
//  - E-mail + password only; e-mail verification is REQUIRED before a session can exist.
//  - Registration goes through our own server action (zod validation, honeypot, IP rate limit, the
//    13+ and terms checks, display-name rules), so Better Auth's raw /sign-up/email HTTP route is off.
//  - Profile edits go through our own action too, so /update-user is off (otherwise a user could skip
//    the display-name rules). Roles and bans are only changed by our services, so every /admin/* HTTP
//    route of the admin plugin is off as well; the plugin is used for its columns and ban enforcement only.
//  - `role`, `banned`, `banReason`, `banExpires` are declared `input: false` by the plugin: a client can't set them.
//  - No cookie cache: a ban or role change takes effect on the very next request.
//  - Telemetry off. Social login not configured.

import { and, count, eq } from "drizzle-orm";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { nextCookies } from "better-auth/next-js";
import { dash } from "@better-auth/infra";
import { admin } from "better-auth/plugins";
import type { AppDb } from "../db/types";
import { account, rateLimit, session, user, verification } from "../db/schema";
import { accountNotConfirmedEmail, existingAccountEmail, resetPasswordEmail, verificationEmail, type Mail } from "../email/templates";
import { LIMITS } from "../platform/constants";
import { displayName } from "../platform/validation";
import { recordAudit } from "../services/audit";
import { isPendingSignUp, sendCompletionLink } from "../services/signup";
import { INFRA_ALLOWED_PATHS } from "./infra-surface";
import { hasSignUpProof } from "./signup-proof";

export type AuthDeps = {
  db: AppDb;
  baseURL: string;
  secret: string;
  trustedOrigins?: string[];
  production: boolean;
  rateLimitEnabled: boolean;
  /** Called for every transactional e-mail. Implementations should not make the caller wait (see sendMailInBackground). */
  sendMail: (mail: Mail) => void | Promise<void>;
  /** Enable the Next.js cookie plugin so server actions can set session cookies. Off in unit tests. */
  nextCookies?: boolean;
  /**
   * Better Auth Infrastructure (Dash) API key, from BETTER_AUTH_API_KEY. Server-only. When absent the dash() plugin is
   * not installed. When present only the allowlisted routes in infra-surface.ts are reachable over HTTP.
   */
  infraApiKey?: string;
  /**
   * Refuse /sign-up/email unless the caller is inside `withSignUpProof` (i.e. signUpAction, after its CAPTCHA check).
   * On for the real app (lib/auth/index.ts). Off for tests, the e2e seed script and tools that build their own instance.
   */
  requireSignUpProof?: boolean;
};

/** Better Auth routes that act on the caller's existing session: where an expired temporary password must be refused. */
const TEMP_PASSWORD_GUARDED_PATHS = new Set(["/get-session", "/change-password", "/delete-user", "/list-sessions", "/revoke-session", "/revoke-sessions", "/revoke-other-sessions"]);

/** HTTP routes that must not be reachable from the browser. Server-side `auth.api.*` calls are unaffected. */
export const DISABLED_PATHS = [
  // we validate and rate limit registration ourselves (app/(platform)/actions/auth.ts)
  "/sign-up/email",
  // profile changes go through our own action (display-name rules, blocked terms)
  "/update-user",
  "/update-session",
  "/verify-password",
  "/change-email",
  // no social or linked accounts
  "/sign-in/social",
  "/link-social",
  "/unlink-account",
  "/list-accounts",
  "/account-info",
  "/get-access-token",
  "/refresh-token",
  // admin plugin: our services own roles, bans and user management
  "/admin/ban-user",
  "/admin/unban-user",
  "/admin/create-user",
  "/admin/get-user",
  "/admin/has-permission",
  "/admin/impersonate-user",
  "/admin/stop-impersonating",
  "/admin/list-user-sessions",
  "/admin/list-users",
  "/admin/remove-user",
  "/admin/revoke-user-session",
  "/admin/revoke-user-sessions",
  "/admin/set-role",
  "/admin/set-user-password",
  "/admin/update-user",
] as const;

/** Every non-parameterised route the infra plugin registers, minus the allowlist, as Better Auth `disabledPaths`. */
function infraDisabledPaths(infra: ReturnType<typeof dash>): string[] {
  const paths = Object.values(infra.endpoints as Record<string, { path?: string }>)
    .map((e) => e.path)
    .filter((p): p is string => typeof p === "string" && !p.includes(":"));
  return paths.filter((p) => !INFRA_ALLOWED_PATHS.includes(p));
}

export function createAuth(deps: AuthDeps) {
  const { db } = deps;
  const origins = [deps.baseURL, ...(deps.trustedOrigins ?? [])];
  // Passed explicitly (never left to the plugin's own env lookup) so the key has exactly one, server-side source.
  const infra = deps.infraApiKey ? dash({ apiKey: deps.infraApiKey }) : null;

  /** Admin-created accounts are the only ones that can still be confirmed by a link (they start on a temporary password). */
  const isAdminCreated = (u: unknown) => Boolean((u as { mustChangePassword?: boolean | null }).mustChangePassword);

  /** A real password change (change-password or reset) ends the temporary-password state. */
  const clearTemporaryPassword = (userId: string) =>
    db.update(user).set({ mustChangePassword: false, temporaryPasswordExpiresAt: null }).where(eq(user.id, userId));

  return betterAuth({
    appName: "Grade Delusion",
    baseURL: deps.baseURL,
    secret: deps.secret,
    trustedOrigins: origins,
    telemetry: { enabled: false },
    disabledPaths: [...DISABLED_PATHS, ...(infra ? infraDisabledPaths(infra) : [])],

    database: drizzleAdapter(db, {
      provider: "pg",
      schema: { user, session, account, verification, rateLimit },
    }),

    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      minPasswordLength: LIMITS.passwordMin,
      maxPasswordLength: LIMITS.passwordMax,
      resetPasswordTokenExpiresIn: 60 * 60,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user: u, url }) => {
        // A PENDING sign-up has no password to reset (see lib/services/signup.ts): "Forgot password" hands the mailbox
        // owner the account-completion link instead, which also collects the consent a reset link never would.
        if (await isPendingSignUp(db, u.id)) {
          await sendCompletionLink(db, { sendMail: deps.sendMail, baseURL: deps.baseURL }, u.id, u.email);
          return;
        }
        await deps.sendMail(resetPasswordEmail({ to: u.email, name: u.name, url }));
      },
      onPasswordReset: async ({ user: u }) => {
        await clearTemporaryPassword(u.id);
        // The reset link went to the mailbox, so using it proves ownership: an account that was never confirmed (a legacy
        // sign-up, or an admin-created one) is confirmed now.
        // For a legacy sign-up the 13+ and Terms ticks were made by whoever filled in the form, not by the person who just proved
        // they own the mailbox, so they are cleared: the owner gives them on first sign-in (the existing consent gate).
        await db
          .update(user)
          .set({ emailVerified: true, ...(isAdminCreated(u) ? {} : { ageConfirmedAt: null, termsAcceptedAt: null }) })
          .where(and(eq(user.id, u.id), eq(user.emailVerified, false)));
      },
      // Someone signing up with an existing address learns nothing on screen; the owner gets an e-mail instead.
      onExistingUserSignUp: async ({ user: u }) => {
        await deps.sendMail(existingAccountEmail({ to: u.email, name: u.name, signInUrl: `${deps.baseURL}/sign-in` }));
      },
    },

    emailVerification: {
      // Public sign-up no longer goes through Better Auth (see lib/services/signup.ts), so this link now exists ONLY for
      // admin-created accounts, which the admin sends explicitly. Nobody is signed in by it: they sign in themselves.
      sendOnSignUp: true,
      sendOnSignIn: true, // an unverified admin-created user who tries to sign in gets a fresh link
      autoSignInAfterVerification: false,
      expiresIn: 60 * 60 * 24,
      sendVerificationEmail: async ({ user: u, url }) => {
        if (isAdminCreated(u)) {
          await deps.sendMail(verificationEmail({ to: u.email, name: u.name, url }));
        } else {
          // A legacy self-registered account that was never confirmed: whoever chose its password may not own the mailbox, so
          // a confirmation link would hand them the account. The owner is pointed at "Forgot password" (a reset proves the
          // mailbox AND replaces the password).
          await deps.sendMail(accountNotConfirmedEmail({ to: u.email, forgotUrl: `${deps.baseURL}/forgot-password` }));
        }
      },
      // Same reason, for confirmation links that were already e-mailed before this change: they can no longer confirm such an account.
      beforeEmailVerification: async (u) => {
        if (!isAdminCreated(u)) {
          throw new APIError("FORBIDDEN", { code: "VERIFICATION_LINK_RETIRED", message: "This confirmation link can't be used. Choose “Forgot password” on the sign-in page to finish setting up your account." });
        }
      },
    },

    user: {
      additionalFields: {
        bio: { type: "string", required: false, input: false },
        ageConfirmedAt: { type: "date", required: false, input: false },
        termsAcceptedAt: { type: "date", required: false, input: false },
        // Admin-created accounts start on a temporary password. Never client-settable.
        mustChangePassword: { type: "boolean", required: false, defaultValue: false, input: false },
        temporaryPasswordExpiresAt: { type: "date", required: false, input: false },
      },
      changeEmail: { enabled: false },
      deleteUser: {
        enabled: true,
        // The platform must never be left without an admin.
        beforeDelete: async (u) => {
          if ((u as { role?: string }).role !== "admin") return;
          const [{ n }] = await db.select({ n: count() }).from(user).where(and(eq(user.role, "admin")));
          if (Number(n) <= 1) {
            throw new APIError("FORBIDDEN", { message: "You're the only admin. Make someone else an admin before deleting your account." });
          }
        },
        // No e-mail address, name or content is written to the audit log: only that a deletion happened.
        afterDelete: async (u) => {
          await recordAudit(db, { action: "account.deleted", targetType: "user", targetId: u.id, details: { selfService: true } });
        },
      },
    },

    session: {
      expiresIn: 60 * 60 * 24 * 14,
      updateAge: 60 * 60 * 24,
      freshAge: 60 * 10,
      // Deliberately no cookieCache: bans and role changes must apply immediately.
    },

    rateLimit: {
      enabled: deps.rateLimitEnabled,
      storage: "database", // shared across serverless instances (in-memory counters reset per cold start)
      window: 10,
      max: 100,
      customRules: {
        "/sign-in/email": { window: 60, max: 10 },
        "/request-password-reset": { window: 600, max: 5 },
        "/send-verification-email": { window: 600, max: 5 },
        "/reset-password": { window: 600, max: 10 },
        "/change-password": { window: 600, max: 10 },
        "/delete-user": { window: 600, max: 5 },
      },
    },

    advanced: {
      // Pinned on explicitly: Better Auth skips these when NODE_ENV=test, and a security check
      // shouldn't depend on an environment variable.
      disableOriginCheck: false,
      disableCSRFCheck: false,
      cookiePrefix: "gd",
      useSecureCookies: deps.production,
      defaultCookieAttributes: { httpOnly: true, sameSite: "lax", secure: deps.production },
    },

    hooks: {
      // Temporary-password accounts, enforced on Better Auth's OWN routes (our server actions are covered by actorOrThrow):
      //  - once the deadline has passed, any session they still hold is deleted and the request is refused, so an old
      //    session can't be used to keep or take over the account;
      //  - while the password is still temporary, a password change always revokes the other sessions, whatever the
      //    client asked for.
      before: createAuthMiddleware(async (ctx) => {
        // Public registration only ever happens through signUpAction, after the CAPTCHA. Admin-created accounts use
        // /admin/create-user (createUser), which is a different route and is not affected.
        if (deps.requireSignUpProof && ctx.path === "/sign-up/email" && !hasSignUpProof()) {
          throw new APIError("FORBIDDEN", { code: "CAPTCHA_REQUIRED", message: "Sign-up must go through the sign-up form." });
        }
        // A password-reset token can never be used to give a PENDING sign-up a password. (None is ever e-mailed for one, see
        // sendResetPassword; this makes that a rule instead of a habit.) Account completion has its own, separate token.
        if (ctx.path === "/reset-password") {
          const token = (ctx.body as { token?: unknown } | undefined)?.token || (ctx.query as { token?: unknown } | undefined)?.token;
          if (typeof token === "string" && token.length > 0) {
            const [row] = await db.select({ userId: verification.value }).from(verification).where(eq(verification.identifier, `reset-password:${token}`)).limit(1);
            if (row && (await isPendingSignUp(db, row.userId))) throw new APIError("BAD_REQUEST", { code: "INVALID_TOKEN", message: "Invalid token" });
          }
        }
        if (!TEMP_PASSWORD_GUARDED_PATHS.has(ctx.path) || !ctx.headers?.get("cookie")) return;
        const current = await getSessionFromCtx(ctx, { disableRefresh: true });
        const u = current?.user as { id: string; mustChangePassword?: boolean | null; temporaryPasswordExpiresAt?: Date | string | null } | undefined;
        if (!u?.mustChangePassword) return;
        const deadline = u.temporaryPasswordExpiresAt ? new Date(u.temporaryPasswordExpiresAt).getTime() : null;
        if (deadline !== null && deadline <= Date.now()) {
          await db.delete(session).where(eq(session.userId, u.id));
          if (ctx.path === "/get-session") return ctx.json(null);
          throw new APIError("UNAUTHORIZED", { code: "TEMPORARY_PASSWORD_EXPIRED", message: "Your temporary password has expired. Use “Forgot password” to choose a new one." });
        }
        if (ctx.path === "/change-password" && (ctx.body as { revokeOtherSessions?: unknown } | undefined)?.revokeOtherSessions !== true) {
          return { context: { ...ctx, body: { ...(ctx.body as object), revokeOtherSessions: true } } };
        }
      }),
    },

    databaseHooks: {
      account: {
        update: {
          // Any real password change (change-password, reset-password) ends the "temporary password" state.
          // (change-password updates one account row and lands here; reset-password uses a bulk update, so it is
          // handled by onPasswordReset below.)
          after: async (a) => {
            if (a?.providerId === "credential" && a.userId && typeof a.password === "string") {
              await clearTemporaryPassword(a.userId);
            }
          },
        },
      },
      session: {
        create: {
          // Runs only after the password was verified, so an expired temporary password isn't disclosed to guessers.
          before: async (sess) => {
            const [u] = await db
              .select({ must: user.mustChangePassword, exp: user.temporaryPasswordExpiresAt })
              .from(user)
              .where(eq(user.id, sess.userId))
              .limit(1);
            if (u?.must && u.exp && u.exp.getTime() <= Date.now()) {
              throw new APIError("FORBIDDEN", {
                code: "TEMPORARY_PASSWORD_EXPIRED",
                message: "Your temporary password has expired. Use “Forgot password” to choose a new one.",
              });
            }
          },
        },
      },
      user: {
        create: {
          // Last line of defence: whatever path creates a user, the name is valid. The age/terms timestamps are the
          // person's own declarations (the sign-up checkboxes), so they are stamped for sign-up and ONLY left empty when
          // the server explicitly passes null (admin-created accounts: the person confirms on first sign-in). A client
          // can't use that: these fields are input:false, so a request can't set them at all.
          before: async (u) => {
            const name = displayName.safeParse(u.name);
            if (!name.success) throw new APIError("BAD_REQUEST", { message: name.error.issues[0]?.message ?? "Invalid display name." });
            const now = new Date();
            const personal = u as { ageConfirmedAt?: unknown; termsAcceptedAt?: unknown };
            return {
              data: {
                ...u,
                name: name.data,
                email: u.email.trim().toLowerCase(),
                ageConfirmedAt: personal.ageConfirmedAt === null ? null : now,
                termsAcceptedAt: personal.termsAcceptedAt === null ? null : now,
              },
            };
          },
        },
      },
    },

    plugins: [
      admin({
        defaultRole: "user",
        adminRoles: ["admin"],
        bannedUserMessage: "Your account has been suspended. If you think this is a mistake, contact the Grade Delusion team.",
      }),
      ...(infra ? [infra] : []),
      ...(deps.nextCookies ? [nextCookies()] : []), // must be last
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
