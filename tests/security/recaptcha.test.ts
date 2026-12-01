import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { captchaConfigured, captchaTestMode } from "@/lib/env";
import { VERIFY_URL, verifyCaptcha } from "@/lib/security/recaptcha";
import { createTestDb, resetDb, type TestDb } from "../helpers/db";

let db: TestDb;
let close: () => Promise<void>;
beforeAll(async () => ({ db, close } = await createTestDb()));
afterAll(async () => close());
beforeEach(async () => {
  await resetDb(db);
  vi.stubEnv("RECAPTCHA_SECRET_KEY", "test-only-secret");
  vi.stubEnv("RECAPTCHA_SITE_KEY", "test-only-site");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const google = (body: unknown, status = 200) => vi.fn(async (..._a: Parameters<typeof fetch>) => new Response(JSON.stringify(body), { status }));
const ok = { success: true, hostname: "localhost", challenge_ts: new Date().toISOString() };
const verify = (token: unknown, fetchImpl: typeof fetch) => verifyCaptcha(db as never, token, { fetchImpl });

describe("verifyCaptcha", () => {
  it("accepts a token Google confirms, sending only the secret and token to Google's endpoint", async () => {
    const f = google(ok);
    expect(await verify("tok-1", f as never)).toEqual({ ok: true });
    const [url, init] = f.mock.calls[0];
    expect(url).toBe(VERIFY_URL);
    const sent = new URLSearchParams(String((init as RequestInit).body));
    expect([...sent.keys()].sort()).toEqual(["response", "secret"]);
    expect(sent.get("secret")).toBe("test-only-secret");
    expect((init as RequestInit).signal).toBeInstanceOf(AbortSignal); // server-side timeout
  });

  it("refuses a missing, blank or non-string token without calling Google", async () => {
    const f = google(ok);
    for (const t of [undefined, null, "", "   ", 42, {}]) expect(await verify(t, f as never)).toEqual({ ok: false, reason: "missing" });
    expect(f).not.toHaveBeenCalled();
  });

  it("refuses an oversized token without calling Google", async () => {
    const f = google(ok);
    expect(await verify("x".repeat(5000), f as never)).toEqual({ ok: false, reason: "invalid" });
    expect(f).not.toHaveBeenCalled();
  });

  it("refuses an invalid token", async () => {
    expect(await verify("bad", google({ success: false, "error-codes": ["invalid-input-response"] }) as never)).toEqual({ ok: false, reason: "invalid" });
    expect(await verify("bad2", google({ success: false }) as never)).toEqual({ ok: false, reason: "invalid" });
  });

  it("refuses an expired token (Google's timeout-or-duplicate, or an old challenge_ts)", async () => {
    expect(await verify("old", google({ success: false, "error-codes": ["timeout-or-duplicate"] }) as never)).toEqual({ ok: false, reason: "expired" });
    const stale = { ...ok, challenge_ts: new Date(Date.now() - 3_600_000).toISOString() };
    expect(await verify("stale", google(stale) as never)).toEqual({ ok: false, reason: "expired" });
  });

  it("refuses a success issued for a different hostname", async () => {
    expect(await verify("other-site", google({ ...ok, hostname: "evil.example" }) as never)).toEqual({ ok: false, reason: "invalid" });
  });

  it("fails closed when Google errors, answers non-JSON, or reports a configuration problem", async () => {
    expect(await verify("a", google({}, 500) as never)).toEqual({ ok: false, reason: "unavailable" });
    expect(await verify("b", (async () => new Response("<html>", { status: 200 })) as never)).toEqual({ ok: false, reason: "unavailable" });
    expect(await verify("c", google({ success: false, "error-codes": ["invalid-input-secret"] }) as never)).toEqual({ ok: false, reason: "unavailable" });
    expect(await verify("d", (async () => { throw new TypeError("fetch failed"); }) as never)).toEqual({ ok: false, reason: "unavailable" });
  });

  it("fails closed on a timeout", async () => {
    const hang = ((_u: string, init: RequestInit) =>
      new Promise((_r, reject) => init.signal!.addEventListener("abort", () => reject(new DOMException("timed out", "TimeoutError"))))) as never;
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const p = verify("slow", hang);
      await vi.advanceTimersByTimeAsync(6_000);
      expect(await p).toEqual({ ok: false, reason: "unavailable" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails closed when the secret key is not configured", async () => {
    vi.stubEnv("RECAPTCHA_SECRET_KEY", "");
    const f = google(ok);
    expect(await verify("tok", f as never)).toEqual({ ok: false, reason: "unavailable" });
    expect(f).not.toHaveBeenCalled();
  });

  it("accepts a token only once, even if Google would say yes twice", async () => {
    const f = google(ok);
    expect(await verify("same", f as never)).toEqual({ ok: true });
    expect(await verify("same", f as never)).toEqual({ ok: false, reason: "expired" });
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("never logs the token or the secret", async () => {
    const spy = vi.mocked(console.error);
    await verify("super-secret-token-value", google({}, 500) as never);
    await verify("another-token-value", (async () => { throw new TypeError("fetch failed: test-only-secret"); }) as never);
    const logged = spy.mock.calls.flat().join(" ");
    expect(logged).not.toContain("super-secret-token-value");
    expect(logged).not.toContain("another-token-value");
    expect(logged).not.toContain("test-only-secret");
  });
});

describe("test-only CAPTCHA mode is impossible on a deployment", () => {
  it("needs the explicit local override and refuses on Vercel", () => {
    expect(captchaTestMode()).toBe(false);
    vi.stubEnv("GD_CAPTCHA_TEST_MODE", "1");
    expect(captchaTestMode()).toBe(false); // no GD_LOCAL
    vi.stubEnv("GD_LOCAL", "1");
    expect(captchaTestMode()).toBe(true);
    vi.stubEnv("VERCEL", "1");
    expect(captchaTestMode()).toBe(false);
    vi.stubEnv("VERCEL", "");
    vi.stubEnv("VERCEL_ENV", "preview");
    expect(captchaTestMode()).toBe(false);
  });

  it("is not a way around a missing key outside the local override", () => {
    vi.stubEnv("GD_CAPTCHA_TEST_MODE", "1");
    vi.stubEnv("RECAPTCHA_SECRET_KEY", "");
    expect(captchaConfigured()).toBe(false);
  });

  it("only test-prefixed tokens pass in test mode, and they are still single-use", async () => {
    vi.stubEnv("GD_CAPTCHA_TEST_MODE", "1");
    vi.stubEnv("GD_LOCAL", "1");
    vi.stubEnv("RECAPTCHA_SECRET_KEY", "");
    const f = google(ok);
    expect(await verify("test-pass:abc", f as never)).toEqual({ ok: true });
    expect(await verify("test-pass:abc", f as never)).toEqual({ ok: false, reason: "expired" });
    expect(await verify("anything-else", f as never)).toEqual({ ok: false, reason: "invalid" });
    expect(f).not.toHaveBeenCalled(); // never contacts Google
  });
});
