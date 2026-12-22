import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { E2E_BASE_URL } from "./constants";
import { completeFromMail, latestMail, linkIn, signIn, signUp } from "./helpers";

// H-3: someone registers an address they don't own. The page the e-mailed link opens asks its owner, and only the owner's own
// password ever works. Own IP: the other specs use up the default one's hourly sign-up allowance.
test.use({ extraHTTPHeaders: { "x-forwarded-for": "198.51.100.83" } });

const QUESTION = "Did you personally create this Grade Delusion account?";
const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

for (const viewport of [{ width: 1280, height: 800 }, { width: 320, height: 640 }]) {
  test(`the owner is asked first, works by keyboard, and can cancel (${viewport.width}px)`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const email = `reject-${viewport.width}-${Date.now()}@e2e.test`;
    await signUp(page, "Attacker Pick", email);
    const link = linkIn(await latestMail(email, /finish creating/i));
    await page.goto(link);

    await expect(page.getByRole("heading", { level: 1, name: QUESTION })).toBeVisible();
    await expect(page.locator("input[type=password]")).toHaveCount(0);
    const text = await page.locator("main").innerText();
    expect(text).not.toContain(email); // the page never repeats the address or the typed name
    expect(text).not.toContain("Attacker Pick");
    expect((await new AxeBuilder({ page }).withTags(TAGS).analyze()).violations).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);

    // continuing without ticking goes nowhere
    await page.getByRole("button", { name: "Yes, continue" }).click();
    await expect(page.getByRole("heading", { level: 1, name: QUESTION })).toBeVisible();

    // tick, continue, look, go back: all by keyboard, with focus following each step
    await page.getByLabel("I personally created this account.").focus();
    await page.keyboard.press("Space");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { level: 1, name: "Finish creating your account" })).toBeFocused();
    expect((await new AxeBuilder({ page }).withTags(TAGS).analyze()).violations).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);

    // two labelled fields, each with its own toggle; a mismatch is explained, on the field, with the cursor put there
    const create = page.getByLabel("Create password");
    const confirm = page.getByLabel("Confirm password");
    await create.fill("a mismatched passphrase 1");
    await confirm.fill("a mismatched passphrase 2");
    await page.getByRole("button", { name: "Show password", exact: true }).click();
    await expect(create).toHaveAttribute("type", "text");
    await expect(confirm).toHaveAttribute("type", "password");
    await page.getByRole("button", { name: "Show confirmed password" }).click();
    await expect(confirm).toHaveAttribute("type", "text");
    await page.getByLabel("I'm 13 or older.").check();
    await page.getByLabel(/I agree to the/).check();
    await page.getByRole("button", { name: "Create my account" }).click();
    await expect(page.getByText(/The passwords don't match/)).toBeVisible();
    await expect(confirm).toBeFocused();
    await expect(confirm).toHaveAccessibleDescription(/don't match/);
    expect(page.url()).toBe(link); // nothing typed ever reaches the address bar
    expect((await new AxeBuilder({ page }).withTags(TAGS).analyze()).violations).toEqual([]);
    await page.getByRole("button", { name: "Back" }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { level: 1, name: QUESTION })).toBeFocused();

    await page.getByRole("button", { name: "I didn't create this account" }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { level: 1, name: "Registration cancelled" })).toBeFocused();
    expect((await new AxeBuilder({ page }).withTags(TAGS).analyze()).violations).toEqual([]);

    await page.goto(link);
    await expect(page.getByText(/expired or was already used/)).toBeVisible();
  });
}

test("the owner chooses the password; it works, the used link doesn't, and only the owner is signed in", async ({ browser }) => {
  const email = `owner-${Date.now()}@e2e.test`;
  const headers = { "x-forwarded-for": "198.51.100.84" };
  const attacker = await (await browser.newContext({ baseURL: E2E_BASE_URL, extraHTTPHeaders: headers })).newPage();
  await signUp(attacker, "Attacker Pick", email);
  const link = linkIn(await latestMail(email, /finish creating/i));

  const owner = await (await browser.newContext({ baseURL: E2E_BASE_URL, extraHTTPHeaders: headers })).newPage();
  await completeFromMail(owner, email, "the owner's own passphrase 9");
  const cookie = (await owner.context().cookies()).find((c) => /session_token/.test(c.name));
  expect(cookie).toMatchObject({ httpOnly: true, sameSite: "Lax" });
  expect((await attacker.context().cookies()).filter((c) => /session_token/.test(c.name))).toEqual([]);
  await owner.context().clearCookies();
  await signIn(owner, email, "the owner's own passphrase 9");
  await expect(owner).toHaveURL(/\/dashboard/);

  await attacker.goto(link);
  await expect(attacker.getByText(/expired or was already used/)).toBeVisible();
  await signIn(attacker, email, "attacker chose this password 1");
  await expect(attacker.getByText(/don't match/)).toBeVisible();
  await owner.context().close();
  await attacker.context().close();
});
