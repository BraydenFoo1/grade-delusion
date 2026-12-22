// H-4: what a Vercel Preview does when Production-only values are missing, or when the live site's address is left in its settings.
// It must stop, never borrow. (Which values Vercel gives a Preview is configuration: see docs/ENVIRONMENT-ISOLATION.md.)
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectDb } from "@/lib/db/connect";
import { assertProductionEmailConfig, authSecret, baseUrl, captchaConfigured, captchaTestMode, DEV_AUTH_SECRET, extraTrustedOrigins, isProduction } from "@/lib/env";
import { site } from "@/lib/site";

const PREVIEW = "grade-delusion-abc123.vercel.app";
beforeEach(() => {
  for (const k of ["DATABASE_URL", "BETTER_AUTH_SECRET", "BETTER_AUTH_URL", "NEXT_PUBLIC_SITE_URL", "RESEND_API_KEY", "EMAIL_FROM", "RECAPTCHA_SITE_KEY", "RECAPTCHA_SECRET_KEY", "AUTH_TRUSTED_ORIGINS", "VERCEL_BRANCH_URL"]) vi.stubEnv(k, "");
  // The local shortcuts are switched on as well: they must be ignored on Vercel.
  for (const [k, v] of Object.entries({ NODE_ENV: "production", VERCEL: "1", VERCEL_ENV: "preview", VERCEL_URL: PREVIEW, VERCEL_PROJECT_PRODUCTION_URL: "gradedelusion.tech", GD_LOCAL: "1", GD_CAPTCHA_TEST_MODE: "1" })) vi.stubEnv(k, v);
});
afterEach(() => vi.unstubAllEnvs());

describe("a Preview without its own settings stops instead of falling back", () => {
  it("no database: refuses, and does not open the embedded one", async () => {
    expect(isProduction()).toBe(true);
    await expect(connectDb()).rejects.toThrow(/DATABASE_URL is required/);
  });
  it("no secret: refuses, and never uses the development secret", () => {
    expect(() => authSecret()).toThrow(/BETTER_AUTH_SECRET is required/);
    vi.stubEnv("BETTER_AUTH_SECRET", "short");
    expect(() => authSecret()).toThrow(/at least 32/);
    expect(DEV_AUTH_SECRET).toMatch(/do-not-use-in-production/);
  });
  it("no e-mail settings: auth refuses to start", () => {
    expect(() => assertProductionEmailConfig()).toThrow(/RESEND_API_KEY is required/);
    vi.stubEnv("RESEND_API_KEY", "re_test");
    expect(() => assertProductionEmailConfig()).toThrow(/EMAIL_FROM is required/);
  });
  it("one reCAPTCHA key is not enough: sign-up stays closed, and the local test mode can't open it", () => {
    vi.stubEnv("RECAPTCHA_SECRET_KEY", "secret-only"); // the Preview's state on 22 December 2026
    expect(captchaConfigured()).toBe(false);
    expect(captchaTestMode()).toBe(false);
  });
});

describe("a Preview never acts as the live site", () => {
  it("ignores the live address, however it is written, and uses its own in e-mailed links", () => {
    for (const live of [site.url, `${site.url}/`, "https://www.gradedelusion.tech", "https://GRADEDELUSION.tech"]) {
      vi.stubEnv("BETTER_AUTH_URL", live);
      expect(baseUrl(), live).toBe(`https://${PREVIEW}`);
    }
    vi.stubEnv("BETTER_AUTH_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", site.url);
    expect(baseUrl()).toBe(`https://${PREVIEW}`);
  });
  it("also ignores whatever domain Vercel reports as Production", () => {
    vi.stubEnv("VERCEL_PROJECT_PRODUCTION_URL", "grade-delusion.vercel.app");
    vi.stubEnv("BETTER_AUTH_URL", "https://grade-delusion.vercel.app");
    expect(baseUrl()).toBe(`https://${PREVIEW}`);
  });
  it("a Preview address of its own is respected", () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://preview.gradedelusion.tech");
    expect(baseUrl()).toBe("https://preview.gradedelusion.tech");
  });
  it("does not trust the live site's origin, while Production is unchanged", () => {
    expect(extraTrustedOrigins()).toEqual([`https://${PREVIEW}`]);
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("BETTER_AUTH_URL", site.url);
    expect(extraTrustedOrigins()).toContain("https://gradedelusion.tech");
    expect(baseUrl()).toBe(site.url);
  });
});
