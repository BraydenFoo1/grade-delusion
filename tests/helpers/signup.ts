import type { Mail } from "@/lib/email/templates";
import { completeSignUp, startSignUp } from "@/lib/services/signup";
import type { TestDb } from "./db";
import { BASE_URL, PASSWORD, type createTestAuth } from "./auth";

type TestAuth = ReturnType<typeof createTestAuth>;

/** The completion token in an e-mailed "finish creating your account" link. */
export function completionTokenIn(mail: Mail): string {
  const link = mail.text.match(/https?:\/\/\S+/)?.[0];
  if (!link) throw new Error(`No link in "${mail.subject}"`);
  return new URL(link).searchParams.get("token") ?? "";
}

/** The newest completion mail sent to `email`. */
export const completionMailTo = (t: TestAuth, email: string): Mail | undefined => t.mails.findLast((m) => m.to === email && /finish creating/i.test(m.subject));

/** Step 1 of public sign-up, against the real service, capturing the e-mail. */
export function startMember(t: TestAuth, db: TestDb, o: { email: string; name?: string }) {
  return startSignUp(db as never, t.auth, { name: o.name ?? "Mei Ling", email: o.email }, { sendMail: (m) => void t.mails.push(m), baseURL: BASE_URL });
}

/**
 * A verified member made through the REAL public flow (pending account, e-mailed link, the owner completing it), so every
 * test that needs "a registered member" exercises the production path. Not signed in.
 */
export async function registerMember(t: TestAuth, db: TestDb, o: { email?: string; name?: string; password?: string } = {}) {
  const email = o.email ?? "mei@example.test";
  const name = o.name ?? "Mei Ling";
  await startMember(t, db, { email, name });
  const mail = completionMailTo(t, email);
  if (!mail) throw new Error(`No completion mail for ${email}`);
  return completeSignUp(db as never, t.auth, { token: completionTokenIn(mail), name, password: o.password ?? PASSWORD, confirmPassword: o.password ?? PASSWORD, createdByMe: true, ageConfirmed: true, termsAccepted: true });
}
