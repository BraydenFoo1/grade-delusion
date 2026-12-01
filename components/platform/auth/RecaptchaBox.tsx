"use client";

import { useCallback, useEffect, useRef, useState } from "react";

// Google reCAPTCHA v2 checkbox, loaded from Google's official script. The token it produces is only a request to be
// verified: the server (lib/security/recaptcha.ts) decides, and a missing, stale or reused token is always refused.

type Grecaptcha = {
  render: (el: HTMLElement, opts: Record<string, unknown>) => number;
  reset: (id?: number) => void;
};
declare global {
  interface Window {
    grecaptcha?: Grecaptcha;
    __gdRecaptchaReady?: () => void;
  }
}

const SCRIPT_SRC = "https://www.google.com/recaptcha/api.js?render=explicit&onload=__gdRecaptchaReady";

let loader: Promise<Grecaptcha> | null = null;
/** Load the official script once per page; a failed load can be retried. */
function loadRecaptcha(): Promise<Grecaptcha> {
  if (window.grecaptcha?.render) return Promise.resolve(window.grecaptcha);
  loader ??= new Promise<Grecaptcha>((resolve, reject) => {
    window.__gdRecaptchaReady = () => (window.grecaptcha ? resolve(window.grecaptcha) : reject(new Error("grecaptcha missing")));
    const s = document.createElement("script");
    s.src = SCRIPT_SRC;
    s.async = true;
    s.defer = true;
    s.onerror = () => {
      s.remove();
      loader = null;
      reject(new Error("script failed"));
    };
    document.head.appendChild(s);
    window.setTimeout(() => {
      if (!window.grecaptcha?.render) {
        s.remove();
        loader = null;
        reject(new Error("script timed out"));
      }
    }, 15_000);
  });
  return loader;
}

type Status = "loading" | "ready" | "failed";

export function RecaptchaBox({
  siteKey,
  testMode,
  resetKey,
  onToken,
  error,
}: {
  siteKey?: string;
  /** Local end-to-end tests only (server-gated): a plain checkbox replaces Google's widget, no external request. */
  testMode?: boolean;
  /** Bump to clear the widget (after any failed submit: a token is single-use). */
  resetKey: number;
  onToken: (token: string | null) => void;
  error?: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const widgetId = useRef<number | null>(null);
  const onTokenRef = useRef(onToken);
  onTokenRef.current = onToken;
  const [status, setStatus] = useState<Status>(testMode ? "ready" : "loading");
  const [attempt, setAttempt] = useState(0);
  const [note, setNote] = useState("");
  const [testChecked, setTestChecked] = useState(false);

  useEffect(() => {
    if (testMode || !siteKey) return;
    let cancelled = false;
    setStatus("loading");
    loadRecaptcha().then(
      (g) => {
        if (cancelled || !host.current) return;
        host.current.replaceChildren(); // strict-mode double mount: never render twice into one node
        const narrow = host.current.parentElement ? host.current.parentElement.clientWidth < 310 : window.innerWidth < 360;
        widgetId.current = g.render(host.current, {
          sitekey: siteKey,
          size: narrow ? "compact" : "normal",
          callback: (t: string) => {
            setNote("");
            onTokenRef.current(t);
          },
          "expired-callback": () => {
            onTokenRef.current(null);
            setNote("The robot check expired. Please tick the box again.");
          },
          "error-callback": () => {
            onTokenRef.current(null);
            setNote("The robot check hit a problem. Check your connection, then tick the box again.");
          },
        });
        setStatus("ready");
      },
      () => {
        if (!cancelled) setStatus("failed");
      },
    );
    return () => {
      cancelled = true;
    };
  }, [siteKey, testMode, attempt]);

  // Parent bumps resetKey after a failed submit.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    setTestChecked(false);
    onTokenRef.current(null);
    if (widgetId.current !== null) window.grecaptcha?.reset(widgetId.current);
  }, [resetKey]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  if (testMode) {
    return (
      <div>
        <label className="flex items-start gap-3 text-[0.9375rem]">
          <input
            type="checkbox"
            checked={testChecked}
            onChange={(e) => {
              setTestChecked(e.target.checked);
              onToken(e.target.checked ? `test-pass:${crypto.randomUUID()}` : null);
            }}
            className="mt-1 size-5 shrink-0 accent-(--hot)"
          />
          <span>I&apos;m not a robot (local test check)</span>
        </label>
        {error ? <p className="pf-error-text mt-2 text-sm font-semibold">{error}</p> : null}
      </div>
    );
  }

  return (
    <div>
      <div className="max-w-full overflow-x-auto" data-testid="recaptcha">
        <div ref={host} aria-label="I'm not a robot check" />
      </div>
      <div aria-live="polite" className="mt-2 text-sm">
        {status === "loading" ? <p className="text-(--muted,inherit)">Loading the robot check…</p> : null}
        {status === "failed" ? (
          <p className="pf-error-text font-semibold">
            The robot check couldn&apos;t load (an ad or script blocker can cause this).{" "}
            <button type="button" onClick={retry} className="pf-link">
              Try again
            </button>
          </p>
        ) : null}
        {note ? <p className="pf-error-text font-semibold">{note}</p> : null}
        {error ? <p className="pf-error-text font-semibold">{error}</p> : null}
      </div>
    </div>
  );
}
