"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { completeSignUpAction, rejectSignUpAction, signUpAction } from "@/app/actions/account";
import { authClient } from "@/lib/auth/client";
import { LIMITS } from "@/lib/platform/constants";
import { safeNext } from "@/lib/platform/redirect";
import { Button, Field, Notice, describe } from "../ui";
import AuthCard from "./AuthCard";
import { RecaptchaBox } from "./RecaptchaBox";

/** Map Better Auth's error shapes to messages that say what happened and what to do next. */
function authMessage(error: { status?: number; code?: string; message?: string } | null | undefined): string {
  if (!error) return "";
  if (error.status === 429) return "Too many attempts. Wait a minute and try again.";
  if (error.status === 401) return "That e-mail and password don't match. Check them and try again.";
  if (error.code === "TEMPORARY_PASSWORD_EXPIRED") return "Your temporary password has expired. Use “Forgot password” below to choose a new one.";
  if (error.code === "BANNED_USER") return "This account is suspended. If you think that's a mistake, e-mail the Grade Delusion team.";
  return error.message || "Something went wrong. Please try again.";
}

function PasswordInput({
  id,
  value,
  onChange,
  autoComplete,
  error,
  hint,
  what,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  autoComplete: "current-password" | "new-password";
  error?: string;
  hint?: boolean;
  /** Names the field in the toggle for screen readers, for forms with more than one password. */
  what?: string;
}) {
  const [shown, setShown] = useState(false);
  return (
    <div className="relative">
      <input
        id={id}
        name={id}
        type={shown ? "text" : "password"}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoComplete={autoComplete}
        required
        minLength={autoComplete === "new-password" ? LIMITS.passwordMin : undefined}
        maxLength={LIMITS.passwordMax}
        className="pf-input pr-20"
        {...describe(id, error, hint)}
      />
      <button
        type="button"
        onClick={() => setShown((s) => !s)}
        aria-pressed={shown}
        className="pf-btn pf-btn-ghost pf-btn-sm absolute right-1 top-1/2 -translate-y-1/2"
      >
        {shown ? "Hide" : "Show"}
        {what ? <span className="sr-only"> {what}</span> : null}
      </button>
    </div>
  );
}

export function SignInForm({ next, notice }: { next?: string; notice?: "reset" | "verified" | "completed" | "deleted" }) {
  const router = useRouter();
  const id = useId();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [unverified, setUnverified] = useState(false);
  const destination = safeNext(next);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setUnverified(false);
    const { error: err } = await authClient.signIn.email({ email: email.trim(), password, callbackURL: destination });
    if (err) {
      // e-mail not verified: a fresh link was sent. (Bans and expired admin-issued temporary passwords are also 403s.)
      if (err.status === 403 && err.code !== "BANNED_USER" && err.code !== "TEMPORARY_PASSWORD_EXPIRED") setUnverified(true);
      else setError(authMessage(err));
      setBusy(false);
      return;
    }
    router.push(destination);
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} className="space-y-5" noValidate={false}>
      {notice === "reset" ? <Notice tone="ok">Password changed. Sign in with your new password.</Notice> : null}
      {notice === "verified" ? <Notice tone="ok">E-mail confirmed. You can sign in now.</Notice> : null}
      {notice === "completed" ? <Notice tone="ok">Your account is ready. Sign in with the password you just chose.</Notice> : null}
      {notice === "deleted" ? <Notice tone="info">Your account was deleted. Take care of yourself, and your grades.</Notice> : null}
      {unverified ? (
        <Notice tone="info">
          <b>Confirm your e-mail first.</b> We just sent a fresh link to that address. Open it, then sign in.
        </Notice>
      ) : null}
      {error ? <Notice tone="error">{error}</Notice> : null}
      <Field label="E-mail" htmlFor={`${id}-email`}>
        <input
          id={`${id}-email`}
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          autoComplete="email"
          inputMode="email"
          required
          className="pf-input"
        />
      </Field>
      <Field label="Password" htmlFor={`${id}-password`}>
        <PasswordInput id={`${id}-password`} value={password} onChange={setPassword} autoComplete="current-password" />
      </Field>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button type="submit" variant="primary" loading={busy}>
          {busy ? "Signing in…" : "Sign in"}
        </Button>
        <Link href="/forgot-password" className="pf-link text-sm">
          Forgot password?
        </Link>
      </div>
      <p className="text-sm">
        Signed up but never chose a password? Use <b>Forgot password</b> and we&apos;ll send you a fresh link to finish.
      </p>
    </form>
  );
}

export function SignUpForm({ siteKey, captchaTestMode }: { siteKey?: string; captchaTestMode?: boolean }) {
  const router = useRouter();
  const id = useId();
  // Only a name and an address. The password, the 13+ and Terms confirmations are given by the owner of the mailbox, on the
  // page the e-mailed link opens, so nobody can set them for someone else's address.
  const [form, setForm] = useState({ name: "", email: "", website: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [fields, setFields] = useState<Record<string, string>>({});
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [captchaReset, setCaptchaReset] = useState(0);
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => setForm((f) => ({ ...f, [k]: v }));

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setFields({});
    if (!captchaToken) {
      setFields({ captcha: "Please tick “I’m not a robot” first." });
      setBusy(false);
      return;
    }
    const res = await signUpAction({ ...form, captchaToken });
    if (res.ok) {
      router.push("/check-email");
      return;
    }
    setError(res.error.message);
    setFields(res.error.fieldErrors ?? {});
    setBusy(false);
    // A token is single-use: whatever went wrong, they tick again for the next attempt.
    setCaptchaToken(null);
    setCaptchaReset((n) => n + 1);
  }

  return (
    <form onSubmit={onSubmit} className="space-y-5">
      {error ? <Notice tone="error">{error}</Notice> : null}
      <Field label="Display name" htmlFor={`${id}-name`} hint="This is the name other students see. Not your e-mail. You can change it when you finish." error={fields.name}>
        <input
          id={`${id}-name`}
          value={form.name}
          onChange={(e) => set("name", e.target.value)}
          autoComplete="nickname"
          required
          minLength={LIMITS.displayNameMin}
          maxLength={LIMITS.displayNameMax}
          className="pf-input"
          {...describe(`${id}-name`, fields.name, true)}
        />
      </Field>
      <Field label="E-mail" htmlFor={`${id}-email`} hint="We'll send you a link to finish creating your account. Other members never see your e-mail." error={fields.email}>
        <input
          id={`${id}-email`}
          type="email"
          value={form.email}
          onChange={(e) => set("email", e.target.value)}
          autoComplete="email"
          inputMode="email"
          required
          className="pf-input"
          {...describe(`${id}-email`, fields.email, true)}
        />
      </Field>

      {/* Honeypot: invisible to people, tempting to bots. */}
      <div aria-hidden className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
        <label htmlFor={`${id}-website`}>Website</label>
        <input id={`${id}-website`} tabIndex={-1} autoComplete="off" value={form.website} onChange={(e) => set("website", e.target.value)} />
      </div>

      <p className="text-[0.9375rem]">
        In the next step you&apos;ll choose a password and confirm that you&apos;re 13 or older and agree to the{" "}
        <Link href="/terms" className="pf-link" target="_blank">
          Terms
        </Link>{" "}
        and{" "}
        <Link href="/privacy" className="pf-link" target="_blank">
          Privacy Policy
        </Link>
        .
      </p>

      <RecaptchaBox siteKey={siteKey} testMode={captchaTestMode} resetKey={captchaReset} onToken={setCaptchaToken} error={fields.captcha} />

      <Button type="submit" variant="primary" loading={busy} className="w-full">
        {busy ? "Sending your link…" : "E-mail me a link"}
      </Button>
    </form>
  );
}

/**
 * The page the e-mailed link opens. First it asks whether the visitor created the account; only then does it ask for a password.
 * The question is a safeguard against a careless click. What makes the flow safe is that no password exists until the holder of
 * the link chooses one here, so there is nothing of the registrant's for a tick to activate.
 */
export function CompleteSignUp({ token, name }: { token: string; name: string }) {
  const router = useRouter();
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState<"ask" | "details" | "rejected">("ask");
  const [form, setForm] = useState({ name, password: "", confirmPassword: "", createdByMe: false, ageConfirmed: false, termsAccepted: false });
  const [busy, setBusy] = useState<"finish" | "reject" | null>(null);
  const [error, setError] = useState("");
  const [fields, setFields] = useState<Record<string, string>>({});
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => setForm((f) => ({ ...f, [k]: v }));

  // Each step replaces the last one, so move focus to its heading: keyboard and screen-reader users land on the new content.
  const shown = useRef(stage);
  useEffect(() => {
    if (shown.current === stage) return;
    shown.current = stage;
    const heading = root.current?.querySelector("h1");
    heading?.setAttribute("tabindex", "-1");
    heading?.focus();
  }, [stage]);

  /** Show field errors and put the cursor on the first one, so nobody has to hunt for it. */
  function showErrors(message: string, errors: Record<string, string>) {
    setError(message);
    setFields(errors);
    requestAnimationFrame(() => root.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus());
  }

  function go(next: typeof stage) {
    setError("");
    setFields({});
    setStage(next);
  }

  async function reject() {
    setBusy("reject");
    setError("");
    const res = await rejectSignUpAction({ token });
    setBusy(null);
    if (res.ok) go("rejected");
    else setError(res.error.message);
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    // Same rule as the server's, checked here first only to save a round trip.
    if (form.password !== form.confirmPassword) return showErrors("", { confirmPassword: "The passwords don't match. Type the same one twice." });
    setBusy("finish");
    setError("");
    setFields({});
    const res = await completeSignUpAction({ token, ...form });
    if (res.ok) {
      router.push(res.data.signedIn ? "/dashboard?welcome=1" : "/sign-in?notice=completed");
      router.refresh();
      return;
    }
    setBusy(null);
    showErrors(res.error.message, res.error.fieldErrors ?? {});
  }

  const box = "mt-1 size-5 shrink-0 accent-(--hot)";

  if (stage === "rejected") {
    return (
      <div ref={root}>
        <AuthCard title="Registration cancelled" intro="The unfinished account and every link for it have been deleted.">
          <div className="space-y-3 text-[0.9375rem]">
            <p>Nobody can use them, and you don&apos;t need to do anything else.</p>
            <p>If someone enters your address again, you&apos;ll get another e-mail. You can ignore it or cancel it the same way.</p>
          </div>
        </AuthCard>
      </div>
    );
  }

  if (stage === "ask") {
    return (
      <div ref={root}>
        <AuthCard
          title="Did you personally create this Grade Delusion account?"
          intro="You got our e-mail because someone entered this address to sign up. Nothing is active yet, and the account has no password."
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              go("details");
            }}
            className="space-y-5"
          >
            {error ? <Notice tone="error">{error}</Notice> : null}
            <label className="flex items-start gap-3 text-[0.9375rem]">
              <input type="checkbox" checked={form.createdByMe} onChange={(e) => set("createdByMe", e.target.checked)} required className={box} />
              <span>I personally created this account.</span>
            </label>
            <ul id={`${id}-next`} className="list-disc space-y-2 pl-5 text-[0.9375rem]">
              <li>
                <b>If you did,</b> you&apos;ll create the password next. Only you will know it.
              </li>
              <li>
                <b>If you didn&apos;t,</b> we&apos;ll delete the unfinished account and its links. If you already have an account of your own, it isn&apos;t affected.
              </li>
            </ul>
            <div className="flex flex-col gap-3">
              <Button type="submit" variant="primary" disabled={busy !== null} aria-describedby={`${id}-next`} className="w-full">
                Yes, continue
              </Button>
              <Button loading={busy === "reject"} onClick={reject} aria-describedby={`${id}-next`} className="w-full">
                {busy === "reject" ? "Cancelling…" : "I didn't create this account"}
              </Button>
            </div>
          </form>
        </AuthCard>
      </div>
    );
  }

  return (
    <div ref={root}>
      <AuthCard title="Finish creating your account" intro="Create a password and confirm two things. Then you're in.">
        <form method="post" onSubmit={onSubmit} className="space-y-5">
          {error ? <Notice tone="error">{error}</Notice> : null}
          <Field label="Display name" htmlFor={`${id}-name`} hint="This is the name other students see. Change it if it isn't yours." error={fields.name}>
            <input
              id={`${id}-name`}
              value={form.name}
              onChange={(e) => set("name", e.target.value)}
              autoComplete="nickname"
              required
              minLength={LIMITS.displayNameMin}
              maxLength={LIMITS.displayNameMax}
              className="pf-input"
              {...describe(`${id}-name`, fields.name, true)}
            />
          </Field>
          <Field label="Create password" htmlFor={`${id}-password`} hint={`${LIMITS.passwordMin} to ${LIMITS.passwordMax} characters. A few random words works well.`} error={fields.password}>
            <PasswordInput id={`${id}-password`} value={form.password} onChange={(v) => set("password", v)} autoComplete="new-password" error={fields.password} hint what="password" />
          </Field>
          <Field label="Confirm password" htmlFor={`${id}-confirm`} hint="Type the same password again." error={fields.confirmPassword}>
            <PasswordInput id={`${id}-confirm`} value={form.confirmPassword} onChange={(v) => set("confirmPassword", v)} autoComplete="new-password" error={fields.confirmPassword} hint what="confirmed password" />
          </Field>

          <fieldset className="space-y-3">
            <legend className="sr-only">Confirmations</legend>
            <label className="flex items-start gap-3 text-[0.9375rem]">
              <input type="checkbox" checked={form.ageConfirmed} onChange={(e) => set("ageConfirmed", e.target.checked)} required className={box} />
              <span>I&apos;m 13 or older.</span>
            </label>
            {fields.ageConfirmed ? <p className="pf-error-text text-sm font-semibold">{fields.ageConfirmed}</p> : null}
            <label className="flex items-start gap-3 text-[0.9375rem]">
              <input type="checkbox" checked={form.termsAccepted} onChange={(e) => set("termsAccepted", e.target.checked)} required className={box} />
              <span>
                I agree to the{" "}
                <Link href="/terms" className="pf-link" target="_blank">
                  Terms
                </Link>{" "}
                and{" "}
                <Link href="/privacy" className="pf-link" target="_blank">
                  Privacy Policy
                </Link>
                , including the community rules.
              </span>
            </label>
            {fields.termsAccepted ? <p className="pf-error-text text-sm font-semibold">{fields.termsAccepted}</p> : null}
          </fieldset>

          <div className="flex flex-col gap-3">
            <Button type="submit" variant="primary" loading={busy === "finish"} className="w-full">
              {busy === "finish" ? "Creating your account…" : "Create my account"}
            </Button>
            <Button variant="ghost" disabled={busy !== null} onClick={() => go("ask")} className="w-full">
              Back
            </Button>
          </div>
        </form>
      </AuthCard>
    </div>
  );
}

export function ForgotPasswordForm() {
  const id = useId();
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const { error: err } = await authClient.requestPasswordReset({ email: email.trim(), redirectTo: "/reset-password" });
    setBusy(false);
    // Same answer whether or not the address has an account, so this form can't be used to find out who is registered.
    if (err?.status === 429) setError(authMessage(err));
    else setSent(true);
  }

  if (sent) {
    return (
      <Notice tone="ok">
        <b>Check your inbox.</b> If that address has an account, a reset link is on its way. It works for one hour.
      </Notice>
    );
  }
  return (
    <form onSubmit={onSubmit} className="space-y-5">
      {error ? <Notice tone="error">{error}</Notice> : null}
      <Field label="E-mail" htmlFor={`${id}-email`}>
        <input id={`${id}-email`} type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" inputMode="email" required className="pf-input" />
      </Field>
      <Button type="submit" variant="primary" loading={busy}>
        {busy ? "Sending…" : "Send reset link"}
      </Button>
    </form>
  );
}

export function ResetPasswordForm({ token, invalid }: { token?: string; invalid?: boolean }) {
  const router = useRouter();
  const id = useId();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  if (invalid || !token) {
    return (
      <div className="space-y-4">
        <Notice tone="error">This reset link is invalid or has expired. Links work once, for one hour.</Notice>
        <Link href="/forgot-password" className="pf-btn pf-btn-primary">
          Get a new link
        </Link>
      </div>
    );
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const { error: err } = await authClient.resetPassword({ newPassword: password, token: token as string });
    if (err) {
      setError(err.message || "That link didn't work. Ask for a new one.");
      setBusy(false);
      return;
    }
    router.push("/sign-in?notice=reset");
  }

  return (
    <form onSubmit={onSubmit} className="space-y-5">
      {error ? <Notice tone="error">{error}</Notice> : null}
      <Field label="New password" htmlFor={`${id}-password`} hint={`At least ${LIMITS.passwordMin} characters. You'll be signed out on every device.`}>
        <PasswordInput id={`${id}-password`} value={password} onChange={setPassword} autoComplete="new-password" hint />
      </Field>
      <Button type="submit" variant="primary" loading={busy}>
        {busy ? "Saving…" : "Save new password"}
      </Button>
    </form>
  );
}
