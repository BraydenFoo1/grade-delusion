// Why an admin skipped e-mail verification for a member. A fixed list, so the audit log records WHY without free text
// that could collect passwords, documents or personal details. Shared by the admin dialog and the server-side check
// (which is the one that counts). No path aliases or server-only imports: the client component imports this too.

export const VERIFY_REASONS = [
  { key: "member_confirmed_directly", label: "The member confirmed the address with us directly" },
  { key: "guardian_confirmed", label: "A parent or guardian confirmed the address" },
  { key: "organiser_confirmed", label: "A school or class organiser confirmed the address" },
  { key: "mail_not_arriving", label: "Verification e-mails are not reaching the member" },
  { key: "admin_created_account", label: "An admin created this account for the member" },
  { key: "other", label: "Other (a short note is required)" },
] as const;

export type VerifyReasonKey = (typeof VERIFY_REASONS)[number]["key"];
export const VERIFY_REASON_KEYS = VERIFY_REASONS.map((r) => r.key) as [VerifyReasonKey, ...VerifyReasonKey[]];
export const VERIFY_NOTE_MAX = 100;
export const VERIFY_NOTE_MIN = 3;

/** True when a note looks like it carries contact details or an identifier (e-mail address, link, phone/ID-like number). */
export function noteLooksIdentifying(note: string): boolean {
  return /\S+@\S+/.test(note) || /https?:\/\/|www\./i.test(note) || /\d(?:[\s-]?\d){5,}/.test(note);
}
