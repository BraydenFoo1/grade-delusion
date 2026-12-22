import { expect, test } from "@playwright/test";

// Every sign-up helper in the other specs ticks the same checkbox, so the success path is exercised throughout the suite.
// (Sign-ups are counted by the per-IP limiter, so this file deliberately makes only one server round trip.)
// Sign-up runs here with the local CAPTCHA stand-in (GD_CAPTCHA_TEST_MODE, local-only): no request ever goes to Google.
// Server-side verification, token reuse, timeouts and direct action calls are covered by tests/security/*.

// Own client address, so this file's attempt is counted in its own per-IP bucket, not the shared "unknown" one the rest of
// the suite is already close to the hourly cap of.
test.use({ extraHTTPHeaders: { "x-forwarded-for": "198.51.100.77" } });

async function fillForm(page: import("@playwright/test").Page, email: string) {
  await page.goto("/sign-up");
  await page.getByLabel("Display name").fill("Robot Check");
  await page.getByLabel("E-mail").fill(email);
}

test("sign-up cannot be submitted without the robot check", async ({ page }) => {
  const email = `norobot-${Date.now()}@e2e.test`;
  await fillForm(page, email);
  await page.getByRole("button", { name: "E-mail me a link" }).click();
  await expect(page.getByText("Please tick “I’m not a robot” first.")).toBeVisible();
  await expect(page).toHaveURL(/\/sign-up/);
});

test("the robot check resets after a failed attempt, so a spent token cannot be resubmitted", async ({ page }) => {
  // The honeypot-free path to a server refusal: a reserved display name.
  await fillForm(page, `reset-${Date.now()}@e2e.test`);
  await page.getByLabel("Display name").fill("Admin");
  const box = page.getByLabel(/I'm not a robot/);
  await box.check();
  await page.getByRole("button", { name: "E-mail me a link" }).click();
  await expect(page.getByText(/reserved/i).first()).toBeVisible();
  await expect(box).not.toBeChecked();
  await page.getByRole("button", { name: "E-mail me a link" }).click();
  await expect(page.getByText("Please tick “I’m not a robot” first.")).toBeVisible();
});
