"use server";

import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { clientIp, run } from "@/lib/actions/run";
import { getAuth } from "@/lib/auth";
import { getDb } from "@/lib/db/client";
import { type ActionResult, AppError, fail, logUnexpected, ok } from "@/lib/platform/errors";
import { isPublicBeta } from "@/lib/platform/mode";
import { authSecret, baseUrl } from "@/lib/env";
import { ipBucket, keyHash } from "@/lib/platform/ip";
import { parse, signUpInput } from "@/lib/platform/validation";
import { assertRateLimit } from "@/lib/services/rate-limit";
import { getSettings } from "@/lib/services/settings";
import { confirmConsent } from "@/lib/services/consent";
import { sendMailInBackground } from "@/lib/email/send";
import { CAPTCHA_MESSAGES, verifyCaptcha } from "@/lib/security/recaptcha";
import { completeSignUp, rejectSignUp, startSignUp } from "@/lib/services/signup";
import { assertNameAllowed, updateProfile } from "@/lib/services/users";

/**
 * Registration, step 1 of 2. Better Auth's own /sign-up/email route is disabled and nothing here sets a password: honeypot,
 * registration switch, IP + per-address throttles, display-name rules and a reCAPTCHA checkbox verified server-side (single-use
 * token, fails closed) come first, then a PENDING account is created (no password, no consent, unverified) and a single-use
 * link is e-mailed. The person who owns the mailbox chooses the password and confirms 13+ / Terms on the page that link opens
 * (completeSignUpAction). The response is identical for new, pending and already-registered addresses.
 */
export async function signUpAction(input: unknown): Promise<ActionResult> {
  // Public beta: registration is closed in code (not a database switch), before anything else is touched.
  if (isPublicBeta()) return fail(new AppError("UNAVAILABLE", "Sign-ups are not open during the public beta."));
  try {
    // Bots fill every field. Pretend it worked and do nothing.
    if (typeof input === "object" && input && "website" in input && (input as { website?: unknown }).website) return ok();

    const data = parse(signUpInput, input);
    const db = await getDb();
    const h = await headers();

    const settings = await getSettings(db);
    if (!settings.registrationOpen) throw new AppError("UNAVAILABLE", "Sign-ups are closed right now. Check back soon.");

    const ip = ipBucket(clientIp(h), 6);
    await assertRateLimit(db, `signup-ip:${keyHash(ip.key, authSecret())}`, ip.limit, 3600, "Signing up");
    await assertRateLimit(db, `signup-email:${keyHash(data.email, authSecret())}`, 3, 3600, "Signing up with that address");
    await assertNameAllowed(db, data.name);

    // Last gate before anything is created. Runs after the cheap checks and throttles, so a flood of bad requests
    // can't be used to spend Google quota, and a throttled caller is still throttled whatever token they hold.
    const captchaToken = typeof input === "object" && input ? (input as { captchaToken?: unknown }).captchaToken : undefined;
    const captcha = await verifyCaptcha(db, captchaToken);
    if (!captcha.ok) {
      throw new AppError(captcha.reason === "unavailable" ? "UNAVAILABLE" : "VALIDATION", CAPTCHA_MESSAGES[captcha.reason], {
        fieldErrors: captcha.reason === "unavailable" ? undefined : { captcha: CAPTCHA_MESSAGES[captcha.reason] },
      });
    }

    await startSignUp(db, await getAuth(), data, { sendMail: (mail) => sendMailInBackground(mail), baseURL: baseUrl() });
    return ok();
  } catch (err) {
    return fail(err);
  }
}

/**
 * Registration, step 2 of 2: the mailbox owner, holding the e-mailed link, chooses a password, confirms they are 13+ and accept
 * the Terms and Privacy Policy. Only here does the account get a password, become verified and have consent recorded. The
 * link is consumed by this POST only; opening it (a scanner, a link preview, another device) changes nothing.
 *
 * Then they are signed in with the password they just chose, through Better Auth's ordinary sign-in, so its rules (bans, session
 * hooks, cookie settings) all apply. If that step fails the account is still finished: `signedIn: false` sends them to sign in.
 */
export async function completeSignUpAction(input: unknown): Promise<ActionResult<{ signedIn: boolean }>> {
  if (isPublicBeta()) return fail(new AppError("UNAVAILABLE", "Sign-ups are not open during the public beta."));
  try {
    const db = await getDb();
    const h = await headers();
    const ip = ipBucket(clientIp(h), 20);
    await assertRateLimit(db, `complete-ip:${keyHash(ip.key, authSecret())}`, ip.limit, 3600, "Finishing sign-up");
    const auth = await getAuth();
    const { email } = await completeSignUp(db, auth, input);
    try {
      await auth.api.signInEmail({ body: { email, password: (input as { password: string }).password }, headers: h });
      return ok({ signedIn: true });
    } catch (err) {
      logUnexpected("[sign-up] finished, but automatic sign-in failed:", err);
      return ok({ signedIn: false });
    }
  } catch (err) {
    return fail(err);
  }
}

/**
 * "I didn't create this account": the mailbox owner, holding the e-mailed link, throws the pending registration away. Only ever
 * touches a PENDING registration (never a real account), and like completion it is a POST: opening the link rejects nothing.
 */
export async function rejectSignUpAction(input: unknown): Promise<ActionResult> {
  if (isPublicBeta()) return fail(new AppError("UNAVAILABLE", "Sign-ups are not open during the public beta."));
  try {
    const db = await getDb();
    const ip = ipBucket(clientIp(await headers()), 20);
    await assertRateLimit(db, `complete-ip:${keyHash(ip.key, authSecret())}`, ip.limit, 3600, "Finishing sign-up");
    await rejectSignUp(db, input);
    return ok();
  } catch (err) {
    return fail(err);
  }
}

export async function updateProfileAction(input: unknown): Promise<ActionResult> {
  const res = await run("participant", async ({ db, actor }) => updateProfile(db, actor, input));
  if (res.ok) revalidatePath("/settings");
  return res;
}

/** First sign-in of an admin-created account: the person confirms, themselves, that they are 13+ and accept the Terms. */
export async function confirmConsentAction(input: unknown): Promise<ActionResult> {
  const res = await run("setup", async ({ db, actor }) => confirmConsent(db, actor, input));
  if (res.ok) revalidatePath("/settings");
  return res;
}
