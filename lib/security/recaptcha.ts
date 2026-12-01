import "server-only";

import type { Db } from "../db/types";
import { authSecret, baseUrl, captchaTestMode, extraTrustedOrigins, recaptchaSecretKey } from "../env";
import { keyHash } from "../platform/ip";
import { consumeRateLimit } from "../services/rate-limit";

/**
 * Server-side verification of a Google reCAPTCHA v2 checkbox token. Fails CLOSED: anything other than an explicit,
 * fresh, first-use success from Google is a refusal. Never logs or returns the token, the secret or Google's body.
 */
export type CaptchaFailure = "missing" | "invalid" | "expired" | "unavailable";
export type CaptchaResult = { ok: true } | { ok: false; reason: CaptchaFailure };

export const VERIFY_URL = "https://www.google.com/recaptcha/api/siteverify";
export const VERIFY_TIMEOUT_MS = 5_000;
const MAX_TOKEN_LENGTH = 4096; // real tokens are ~2 KB; anything bigger is junk we won't forward
const MAX_TOKEN_AGE_MS = 10 * 60 * 1000; // Google expires tokens after 2 minutes; this is a second, stricter-than-needed bound
/** A token is valid once. Remembered for longer than Google's own expiry so replays are refused even if Google were lenient. */
const REPLAY_WINDOW_SEC = 2 * 60 * 60;

/** User-facing wording for each failure (no detail about Google's response). */
export const CAPTCHA_MESSAGES: Record<CaptchaFailure, string> = {
  missing: "Please tick “I’m not a robot” before creating your account.",
  invalid: "We couldn’t verify that you’re not a robot. Please tick the box again.",
  expired: "The “I’m not a robot” check expired. Please tick the box again.",
  unavailable: "We couldn’t reach the robot check just now, so sign-up is paused for a moment. Please try again shortly.",
};

type GoogleResponse = { success?: unknown; hostname?: unknown; challenge_ts?: unknown; "error-codes"?: unknown };

function allowedHostnames(): string[] {
  const hosts: string[] = [];
  const add = (u: string) => {
    try {
      hosts.push(new URL(u).hostname.toLowerCase());
    } catch {
      /* ignore malformed */
    }
  };
  try {
    add(baseUrl());
  } catch {
    /* production without BETTER_AUTH_URL fails elsewhere */
  }
  extraTrustedOrigins().forEach(add);
  return hosts;
}

/** Test-only stand-in; unreachable unless captchaTestMode() (explicit local override, never on Vercel). */
function verifyTestToken(token: string): CaptchaResult {
  if (token.startsWith("test-pass:")) return { ok: true };
  if (token === "test-expired") return { ok: false, reason: "expired" };
  if (token === "test-unavailable") return { ok: false, reason: "unavailable" };
  return { ok: false, reason: "invalid" };
}

export async function verifyCaptcha(
  db: Db,
  token: unknown,
  opts: { fetchImpl?: typeof fetch; now?: () => number } = {},
): Promise<CaptchaResult> {
  if (typeof token !== "string" || token.trim() === "") return { ok: false, reason: "missing" };
  if (token.length > MAX_TOKEN_LENGTH) return { ok: false, reason: "invalid" };

  const testMode = captchaTestMode();
  const secret = recaptchaSecretKey();
  if (!testMode && !secret) {
    console.error("[captcha] RECAPTCHA_SECRET_KEY is not set; refusing sign-up (fail closed).");
    return { ok: false, reason: "unavailable" };
  }

  // Single use, enforced here as well as by Google: the first attempt with a token consumes it, pass or fail.
  const replay = await consumeRateLimit(db, `captcha-token:${keyHash(token, authSecret())}`, 1, REPLAY_WINDOW_SEC);
  if (!replay.allowed) return { ok: false, reason: "expired" };

  if (testMode) return verifyTestToken(token);

  let body: GoogleResponse;
  try {
    const res = await (opts.fetchImpl ?? fetch)(VERIFY_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      // Only the secret and the token. The visitor's IP is optional for Google and deliberately not sent.
      body: new URLSearchParams({ secret: secret!, response: token }),
      signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
      cache: "no-store",
    });
    if (!res.ok) {
      console.error(`[captcha] verification service answered HTTP ${res.status}`);
      return { ok: false, reason: "unavailable" };
    }
    body = (await res.json()) as GoogleResponse;
  } catch (err) {
    // Timeout, DNS, TLS, bad JSON: the error class only (the message could echo the request).
    console.error(`[captcha] verification request failed: ${(err as Error | undefined)?.name ?? "Error"}`);
    return { ok: false, reason: "unavailable" };
  }
  if (typeof body !== "object" || body === null) return { ok: false, reason: "unavailable" };

  if (body.success !== true) {
    const codes = Array.isArray(body["error-codes"]) ? (body["error-codes"] as unknown[]).filter((c): c is string => typeof c === "string") : [];
    if (codes.includes("timeout-or-duplicate")) return { ok: false, reason: "expired" };
    if (codes.includes("missing-input-response")) return { ok: false, reason: "missing" };
    if (codes.includes("invalid-input-response")) return { ok: false, reason: "invalid" };
    if (codes.length === 0) return { ok: false, reason: "invalid" };
    // Anything else (bad secret, bad request...) is OUR configuration: log the codes (not secrets), refuse.
    console.error(`[captcha] verification rejected by Google: ${codes.slice(0, 5).join(",").slice(0, 120)}`);
    return { ok: false, reason: "unavailable" };
  }

  // A real success must also come from one of our own hostnames and be recent.
  if (typeof body.hostname === "string") {
    const allowed = allowedHostnames();
    if (allowed.length > 0 && !allowed.includes(body.hostname.toLowerCase())) return { ok: false, reason: "invalid" };
  }
  if (typeof body.challenge_ts === "string") {
    const ts = Date.parse(body.challenge_ts);
    if (Number.isFinite(ts) && (opts.now?.() ?? Date.now()) - ts > MAX_TOKEN_AGE_MS) return { ok: false, reason: "expired" };
  }
  return { ok: true };
}
