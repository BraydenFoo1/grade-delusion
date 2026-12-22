import { and, eq, or, sql } from "drizzle-orm";
import { z } from "zod";
import { user } from "@/lib/db/schema";
import type { AppDb } from "@/lib/db/types";
import type { Actor } from "@/lib/platform/actor";
import { parse } from "@/lib/platform/validation";
import { legal } from "@/lib/site";
import { recordAudit } from "./audit";

// The same two declarations, with the same wording, as public sign-up (signUpInput). Strict: nothing else is accepted,
// in particular no user id and no timestamp.
export const consentInput = z
  .object({
    ageConfirmed: z.literal(true, { error: "You must be 13 or older to join." }),
    termsAccepted: z.literal(true, { error: "Accept the terms and privacy policy to continue." }),
  })
  .strict();

/**
 * The signed-in person confirms, for themselves, that they are 13 or older and accept the Terms and Privacy Policy.
 * This is what admin-created accounts do on first sign-in (they are created with both timestamps empty, because an
 * admin can't make those declarations on someone's behalf).
 *  - Only the acting user's own row, never a client-supplied id; only timestamps that are still empty are filled.
 *  - Idempotent: already confirmed means nothing changes and nothing is audited (the original dates stay).
 *  - Reachable only through run("setup"), which requires the temporary password to have been replaced first.
 */
export async function confirmConsent(db: AppDb, actor: Actor, input: unknown): Promise<void> {
  parse(consentInput, input);
  const now = new Date();
  const updated = await db
    .update(user)
    .set({
      ageConfirmedAt: sql`coalesce(${user.ageConfirmedAt}, ${now})`,
      termsAcceptedAt: sql`coalesce(${user.termsAcceptedAt}, ${now})`,
    })
    .where(and(eq(user.id, actor.id), or(sql`${user.ageConfirmedAt} is null`, sql`${user.termsAcceptedAt} is null`)))
    .returning({ id: user.id });
  if (updated.length === 1) await recordAudit(db, { actor, action: "account.consent_confirmed", targetType: "user", targetId: actor.id, details: { via: "first-sign-in", termsVersion: legal.version, privacyVersion: legal.version } });
}
