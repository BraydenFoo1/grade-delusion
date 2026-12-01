"use client";

import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import { createUserAction } from "@/app/actions/admin";
import { LIMITS } from "@/lib/platform/constants";
import { Button, Field, Notice } from "../ui";

/** Admin-only. There is deliberately no role field: the server always creates an ordinary user. */
export function AddUserForm() {
  const router = useRouter();
  const uid = useId();
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [bypass, setBypass] = useState(false);
  const [confirmEmail, setConfirmEmail] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [done, setDone] = useState("");

  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

  function submit(e: FormEvent) {
    e.preventDefault();
    setError("");
    setFieldErrors({});
    if (bypass) {
      if (!same(email, confirmEmail)) {
        setFieldErrors({ confirmEmail: "The two addresses don't match." });
        return;
      }
      setConfirming(true); // a verified account needs an explicit second look at the address
      return;
    }
    void create();
  }

  async function create() {
    setBusy(true);
    setError("");
    setFieldErrors({});
    setDone("");
    const res = await createUserAction({ email, name, password, bypassEmailVerification: bypass, ...(bypass ? { confirmEmail } : {}) });
    setBusy(false);
    setConfirming(false);
    if (!res.ok) {
      setError(res.error.message);
      setFieldErrors(res.error.fieldErrors ?? {});
      return;
    }
    setDone(
      bypass
        ? "Account created and marked verified. Give them the temporary password; they must change it at first sign-in."
        : "Account created. A verification e-mail was sent; they must confirm it, then change the temporary password.",
    );
    setEmail("");
    setName("");
    setPassword("");
    setConfirmEmail("");
    setBypass(false);
    setOpen(false); // back to the collapsed view, which is where the confirmation message is shown
    router.refresh();
  }

  if (!open) {
    return (
      <div>
        <Button variant="ghost" onClick={() => setOpen(true)}>
          Add user
        </Button>
        {done ? <Notice tone="ok" className="mt-3">{done}</Notice> : null}
      </div>
    );
  }

  if (confirming) {
    return (
      <section role="alertdialog" aria-labelledby={`${uid}-confirm-title`} aria-describedby={`${uid}-confirm-desc`} className="pf-panel space-y-3 p-4">
        <h2 id={`${uid}-confirm-title`} className="text-lg font-semibold">
          Create a VERIFIED account for this address?
        </h2>
        <p className="rounded-md border-2 p-3 text-lg font-bold [overflow-wrap:anywhere]">{email.trim().toLowerCase()}</p>
        <div id={`${uid}-confirm-desc`}>
          <Notice tone="error">
            <b>No e-mail will be sent and nobody will prove they own this mailbox.</b> If this address is mistyped, whoever owns the real
            mailbox can reset the password and take over the account. Check every character.
          </Notice>
        </div>
        {error ? <Notice tone="error">{error}</Notice> : null}
        <div className="flex flex-wrap gap-2">
          <Button variant="danger" loading={busy} onClick={() => void create()}>
            Yes, create verified account
          </Button>
          <Button variant="ghost" onClick={() => setConfirming(false)}>
            Go back and edit
          </Button>
        </div>
      </section>
    );
  }

  return (
    <form onSubmit={submit} className="pf-panel space-y-3 p-4" aria-label="Add user">
      <h2 className="text-lg font-semibold">Add user</h2>
      {error ? <Notice tone="error">{error}</Notice> : null}
      <Field label="E-mail address" htmlFor={`${uid}-email`} error={fieldErrors.email}>
        <input id={`${uid}-email`} type="email" required autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} className="pf-input" maxLength={254} />
      </Field>
      <Field label="Display name" htmlFor={`${uid}-name`} error={fieldErrors.name}>
        <input id={`${uid}-name`} required autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} className="pf-input" maxLength={LIMITS.displayNameMax} />
      </Field>
      <Field label="Temporary password" htmlFor={`${uid}-pw`} hint={`At least ${LIMITS.passwordMin} characters. It expires after 7 days and must be changed at first sign-in.`} error={fieldErrors.password}>
        <input id={`${uid}-pw`} type="password" required autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} className="pf-input" minLength={LIMITS.passwordMin} maxLength={LIMITS.passwordMax} />
      </Field>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" checked={bypass} onChange={(e) => setBypass(e.target.checked)} className="mt-1" />
        <span>
          Skip e-mail verification: mark the address as verified and send no e-mail. <b>This bypasses proof that they own the mailbox.</b> Only do
          this if you have confirmed the address with them directly.
        </span>
      </label>
      {bypass ? (
        <Field label="Type the e-mail address again" htmlFor={`${uid}-email2`} hint="Required when skipping verification, to catch typos." error={fieldErrors.confirmEmail}>
          <input
            id={`${uid}-email2`}
            type="email"
            required
            autoComplete="off"
            onPaste={(e) => e.preventDefault()}
            value={confirmEmail}
            onChange={(e) => setConfirmEmail(e.target.value)}
            className="pf-input"
            maxLength={254}
          />
        </Field>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit" loading={busy}>
          Create account
        </Button>
        <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
