"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { verifyUserEmailAction } from "@/app/actions/admin";
import { VERIFY_NOTE_MAX, VERIFY_NOTE_MIN, VERIFY_REASONS, type VerifyReasonKey } from "@/lib/platform/verification-reasons";
import { Button, Field, Notice } from "../ui";

/**
 * Admin-only "Manually verify email" for an unverified ordinary member. The page only renders this when it applies;
 * the server decides again (admin re-checked in the database, ordinary users only, never yourself, still unverified).
 */
export function VerifyEmailPanel({ userId, email }: { userId: string; email: string }) {
  const router = useRouter();
  const uid = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [reason, setReason] = useState<VerifyReasonKey | "">("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);

  const timer = useRef<number | undefined>(undefined);
  useEffect(() => {
    const d = dialog.current;
    return () => {
      d?.close();
      window.clearTimeout(timer.current);
    };
  }, []);

  function open() {
    setError("");
    setReason("");
    setNote("");
    dialog.current?.showModal();
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    // expectedEmail is the address shown in this dialog: the server refuses if the account's address is different.
    const res = await verifyUserEmailAction({ userId, expectedEmail: email, reason, ...(reason === "other" ? { note } : {}), confirm: true });
    setBusy(false);
    if (!res.ok) return setError(res.error.message);
    dialog.current?.close();
    setDone(true);
    // Once refreshed the account is verified and this whole panel disappears, so keep the confirmation on screen for a
    // moment first (the same pause the moderation controls use).
    timer.current = window.setTimeout(() => router.refresh(), 1600);
  }

  if (done) return <Notice tone="ok">E-mail address marked as verified. The action is in the audit log.</Notice>;

  return (
    <div className="space-y-2">
      <p className="pf-muted text-sm">This member hasn&apos;t confirmed their e-mail address yet.</p>
      <Button variant="ghost" onClick={open}>
        Manually verify email
      </Button>
      <dialog ref={dialog} aria-labelledby={`${uid}-title`} className="pf-card max-w-lg p-5 backdrop:bg-black/50">
        <form onSubmit={submit} className="space-y-4">
          <h2 id={`${uid}-title`} className="text-xl font-bold">
            Manually verify this e-mail address?
          </h2>
          <p className="rounded-md border-2 p-3 text-lg font-bold [overflow-wrap:anywhere]">{email}</p>
          <Notice tone="error">
            <b>This skips the proof that this person owns this mailbox.</b> Whoever controls this address can reset the password and take
            over the account. Only continue if you have confirmed, outside Grade Delusion, that the address is correct and belongs to this
            member. Their ban status, role and e-mail address are not changed. If they signed up themselves, they choose a new password with
            “Forgot password”: any password given at sign-up is removed.
          </Notice>
          {error ? <Notice tone="error">{error}</Notice> : null}
          <Field
            label="Reason (recorded in the audit log)"
            htmlFor={`${uid}-reason`}
            hint="Choose one. Don't enter passwords, identity documents, sensitive personal information or any identifying detail you don't need."
          >
            <select id={`${uid}-reason`} value={reason} onChange={(e) => setReason(e.target.value as VerifyReasonKey | "")} required className="pf-input">
              <option value="">Choose a reason…</option>
              {VERIFY_REASONS.map((r) => (
                <option key={r.key} value={r.key}>
                  {r.label}
                </option>
              ))}
            </select>
          </Field>
          {reason === "other" ? (
            <Field label="Short note" htmlFor={`${uid}-note`} hint={`${VERIFY_NOTE_MIN} to ${VERIFY_NOTE_MAX} characters. No e-mail addresses, links or numbers.`}>
              <input id={`${uid}-note`} value={note} onChange={(e) => setNote(e.target.value)} required minLength={VERIFY_NOTE_MIN} maxLength={VERIFY_NOTE_MAX} className="pf-input" />
            </Field>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="danger" loading={busy} disabled={!reason || (reason === "other" && note.trim().length < VERIFY_NOTE_MIN)}>
              Yes, mark as verified
            </Button>
            <Button type="button" variant="ghost" onClick={() => dialog.current?.close()}>
              Cancel
            </Button>
          </div>
        </form>
      </dialog>
    </div>
  );
}
