"use server";

import { APIError } from "better-auth/api";
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { clientIp, run } from "@/lib/actions/run";
import { getAuth } from "@/lib/auth";
import { getDb } from "@/lib/db/client";
import { type ActionResult, AppError, fail, ok } from "@/lib/platform/errors";
import { isPublicBeta } from "@/lib/platform/mode";
import { authSecret } from "@/lib/env";
import { ipBucket, keyHash } from "@/lib/platform/ip";
import { parse, signUpInput } from "@/lib/platform/validation";
import { assertRateLimit } from "@/lib/services/rate-limit";
import { getSettings } from "@/lib/services/settings";
import { confirmConsent } from "@/lib/services/consent";
import { withSignUpProof } from "@/lib/auth/signup-proof";
import { CAPTCHA_MESSAGES, verifyCaptcha } from "@/lib/security/recaptcha";
import { assertNameAllowed, updateProfile } from "@/lib/services/users";

/**
 * Registration. Better Auth's own /sign-up/email route is disabled, so every account passes through here:
 * honeypot, registration switch, IP + per-address throttles, 13+ and terms, display-name rules, and a reCAPTCHA
 * checkbox verified server-side (single-use token, fails closed) just before the account is created.
 * The response is identical for new and existing addresses (the owner of an existing address gets an e-mail).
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

    const auth = await getAuth();
    try {
      // After they click the e-mailed link they land signed in on their dashboard. withSignUpProof opens the gate
      // that Better Auth's own /sign-up/email hook holds shut for every other caller.
      await withSignUpProof(() =>
        auth.api.signUpEmail({
          body: { name: data.name, email: data.email, password: data.password, callbackURL: "/dashboard?welcome=1" },
          headers: h,
        }),
      );
    } catch (err) {
      if (err instanceof APIError && err.statusCode === 400) {
        throw new AppError("VALIDATION", err.body?.message ?? "Please check what you entered.");
      }
      throw err;
    }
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
