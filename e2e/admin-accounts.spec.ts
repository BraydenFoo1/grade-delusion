import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { E2E_BASE_URL, E2E_FIXTURES, E2E_PASSWORD } from "./constants";
import { authState, latestMail, linkIn, signIn } from "./helpers";

// Admin account workflow, in a real browser against the throwaway e2e database and the dev e-mail outbox:
// Add user (with and without skipping verification), manual verification, the first sign-in of an admin-created
// account (temporary password -> new password -> own confirmation), an expired temporary password, and who is refused.
// One server and one database: the tests run in order and share state on purpose (a created account is used later).

test.describe.configure({ mode: "serial" });

const stamp = Date.now();
const TEMP = "Temporary-pass-phrase-1!";
const NEW_PASSWORD = "A-brand-new-passphrase-77!";
const noMailWithin = async (to: string, ms = 2500) => {
  await expect(latestMail(to, undefined, ms)).rejects.toThrow(/No e-mail to/);
};

async function open(browser: Browser, who: "admin" | "mod" | "fan" | "anon"): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext(who === "anon" ? { baseURL: E2E_BASE_URL } : { storageState: authState(who), baseURL: E2E_BASE_URL });
  return { context, page: await context.newPage() };
}
async function openAddUser(page: Page) {
  await page.goto("/admin/users");
  await page.getByRole("button", { name: "Add user" }).click();
  await expect(page.getByRole("form", { name: "Add user" })).toBeVisible();
}
async function fillAddUser(page: Page, v: { email: string; name: string; password?: string }) {
  await page.getByLabel("E-mail address", { exact: true }).fill(v.email);
  await page.getByLabel("Display name").fill(v.name);
  await page.getByLabel("Temporary password").fill(v.password ?? TEMP);
}
/** The user's detail page, found through the admin search (the admin sees full e-mail addresses). */
async function openUserPage(page: Page, email: string, name: string) {
  await page.goto(`/admin/users?q=${encodeURIComponent(email)}`);
  await page.getByRole("link", { name, exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
}

const createdPlain = `plain-${stamp}@e2e.test`;
const createdVerified = `verified-${stamp}@e2e.test`;

test.describe("Add user (admin)", () => {
  test("without skipping verification: account created, verification e-mail sent, shown as unconfirmed", async ({ browser }) => {
    const { context, page } = await open(browser, "admin");
    await openAddUser(page);
    await fillAddUser(page, { email: createdPlain, name: "Paula Plain" });
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page.getByText(/Account created\. A verification e-mail was sent/)).toBeVisible();
    const mail = await latestMail(createdPlain, /confirm/i);
    expect(linkIn(mail)).toContain("/verify-email");
    await page.goto(`/admin/users?q=${encodeURIComponent(createdPlain)}`);
    await expect(page.getByRole("cell", { name: createdPlain })).toBeVisible(); // the table cell (the search caption repeats the address)
    await expect(page.getByText("(unconfirmed)")).toBeVisible();
    await context.close();
  });

  test("cancelling creates nothing", async ({ browser }) => {
    const { context, page } = await open(browser, "admin");
    const email = `cancelled-${stamp}@e2e.test`;
    await openAddUser(page);
    await fillAddUser(page, { email, name: "Cora Cancelled" });
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("form", { name: "Add user" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Add user" })).toBeVisible();
    await page.goto(`/admin/users?q=${encodeURIComponent(email)}`);
    await expect(page.getByText("No accounts match")).toBeVisible();
    await noMailWithin(email, 1000);
    await context.close();
  });

  test("validation failures: duplicate address, bad display name, short password, mismatched confirmation", async ({ browser }) => {
    const { context, page } = await open(browser, "admin");
    await openAddUser(page);

    await fillAddUser(page, { email: "fan@e2e.test", name: "Dupe Person" });
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page.getByText("An account with that e-mail address already exists.").first()).toBeVisible();

    await fillAddUser(page, { email: `badname-${stamp}@e2e.test`, name: "a@b.com" });
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page.getByText("Use letters, numbers, spaces and . _ ' - only.").first()).toBeVisible();

    // too short: the browser itself refuses to submit, so no request is made and no notice appears
    await fillAddUser(page, { email: `short-${stamp}@e2e.test`, name: "Short Pass", password: "short" });
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page.getByLabel("Temporary password")).toHaveJSProperty("validity.valid", false);
    await expect(page.getByText(/Account created/)).toHaveCount(0);

    // skipping verification: the second e-mail must match exactly, and nothing is confirmed until it does
    await fillAddUser(page, { email: `typo-${stamp}@e2e.test`, name: "Typo Person" });
    await page.getByRole("checkbox", { name: /Skip e-mail verification/ }).check();
    await page.getByLabel("Type the e-mail address again").fill(`tpyo-${stamp}@e2e.test`);
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page.getByText("The two addresses don't match.")).toBeVisible();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);

    await page.goto(`/admin/users?q=${stamp}`);
    await expect(page.getByText(`typo-${stamp}@e2e.test`)).toHaveCount(0);
    await context.close();
  });

  test("skipping verification: second look at the address, can go back, then creates a verified account with no e-mail", async ({ browser }) => {
    const { context, page } = await open(browser, "admin");
    await openAddUser(page);
    await fillAddUser(page, { email: createdVerified, name: "Vera Verified" });
    await page.getByRole("checkbox", { name: /Skip e-mail verification/ }).check();
    await page.getByLabel("Type the e-mail address again").fill(createdVerified);
    await page.getByRole("button", { name: "Create account" }).click();

    const confirm = page.getByRole("alertdialog");
    await expect(confirm).toBeVisible();
    await expect(confirm.getByText(createdVerified)).toBeVisible();
    await expect(confirm.getByText(/nobody will prove they own this mailbox/)).toBeVisible();
    await confirm.getByRole("button", { name: "Go back and edit" }).click();
    await expect(page.getByLabel("E-mail address", { exact: true })).toHaveValue(createdVerified); // nothing was lost
    await page.getByRole("button", { name: "Create account" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Yes, create verified account" }).click();

    await expect(page.getByText(/Account created and marked verified/)).toBeVisible();
    await noMailWithin(createdVerified);
    await page.goto(`/admin/users?q=${encodeURIComponent(createdVerified)}`);
    await expect(page.getByRole("cell", { name: createdVerified })).toBeVisible(); // the table cell (the search caption repeats the address)
    await expect(page.getByText("(unconfirmed)")).toHaveCount(0);

    await page.goto("/admin/audit?action=user.created_by_admin");
    await expect(page.getByText(/emailVerificationBypassed: true/).first()).toBeVisible(); // also the seeded fixture's entry
    await expect(page.getByText(/personalConsentPending: true/).first()).toBeVisible();
    await expect(page.getByText(createdVerified)).toHaveCount(0); // the audit log carries ids, never addresses
    await context.close();
  });
});

test.describe("first sign-in of an admin-created account", () => {
  test("temporary password -> must choose a new one -> must confirm age and Terms themselves -> can participate", async ({ browser }) => {
    const { context, page } = await open(browser, "anon");
    await signIn(page, createdVerified, TEMP);
    await expect(page).toHaveURL(/\/settings\?password=required/);
    await expect(page.getByText(/An admin created your account with a temporary password/)).toBeVisible();
    await expect(page.getByRole("heading", { name: "Confirm your details" })).toBeVisible();
    await expect(page.getByText(/after you choose your new password/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Confirm and continue" })).toHaveCount(0); // not offered while the admin-set password is in use

    // every other page sends them back here
    await page.goto("/submit");
    await expect(page).toHaveURL(/\/settings\?password=required/);

    await page.getByLabel("Current password").fill(TEMP);
    await page.getByLabel("New password").fill(NEW_PASSWORD);
    await page.getByRole("button", { name: "Change password" }).click();
    await expect(page.getByRole("button", { name: "Confirm and continue" })).toBeVisible();
    await expect(page.getByText(/An admin created your account with a temporary password/)).toHaveCount(0);

    // the password is theirs now, but they still can't post until they have confirmed for themselves
    await page.goto("/submit");
    await expect(page).toHaveURL(/\/settings\?consent=required/);

    // both boxes are required: the browser refuses to submit with either missing
    await page.getByRole("button", { name: "Confirm and continue" }).click();
    await expect(page.getByLabel("I'm 13 or older.")).toHaveJSProperty("validity.valid", false);
    await page.getByLabel("I'm 13 or older.").check();
    await page.getByRole("button", { name: "Confirm and continue" }).click();
    await expect(page.getByLabel(/I agree to the/)).toHaveJSProperty("validity.valid", false);
    await expect(page).toHaveURL(/\/settings/);

    await page.getByLabel(/I agree to the/).check();
    await page.getByRole("button", { name: "Confirm and continue" }).click();
    await expect(page).toHaveURL(/\/dashboard/);
    await page.goto("/submit");
    await expect(page).toHaveURL(/\/submit$/);
    await expect(page.getByLabel("Your delusion")).toBeVisible();

    // the temporary password no longer works
    await page.context().clearCookies();
    await signIn(page, createdVerified, TEMP);
    await expect(page.getByText(/don't match/)).toBeVisible();
    await context.close();
  });

  test("an expired temporary password is refused with a clear message, and a reset by e-mail recovers the account", async ({ browser }) => {
    const x = E2E_FIXTURES.expiredTemp;
    const { context, page } = await open(browser, "anon");
    await signIn(page, x.email, x.password);
    await expect(page.getByText(/Your temporary password has expired/)).toBeVisible();
    await expect(page).toHaveURL(/\/sign-in/);
    await expect(page.getByText(/confirm your e-mail/i)).toHaveCount(0); // not mistaken for an unverified address

    await page.goto("/forgot-password");
    await page.getByLabel("E-mail").fill(x.email);
    await page.getByRole("button", { name: "Send reset link" }).click();
    await expect(page.getByText("Check your inbox.")).toBeVisible();
    await page.goto(linkIn(await latestMail(x.email, /reset/i)));
    await page.getByLabel("New password").fill(NEW_PASSWORD);
    await page.getByRole("button", { name: "Save new password" }).click();
    await expect(page).toHaveURL(/\/sign-in\?notice=reset/);

    await signIn(page, x.email, NEW_PASSWORD);
    // they chose their own password, but nobody has confirmed their age and Terms yet
    await expect(page).toHaveURL(/\/settings\?consent=required/);
    await expect(page.getByRole("button", { name: "Confirm and continue" })).toBeVisible();
    await expect(page.getByText(/An admin created your account with a temporary password/)).toHaveCount(0);

    await page.context().clearCookies(); // signed-in visitors are redirected away from /sign-in
    await signIn(page, x.email, x.password); // the expired temporary password is gone for good
    await expect(page.getByText(/don't match/)).toBeVisible();
    await context.close();
  });
});

test.describe("Manually verify email (admin)", () => {
  test("cancel and validation leave the account unverified", async ({ browser }) => {
    const f = E2E_FIXTURES.pendingCancel;
    const { context, page } = await open(browser, "admin");
    await openUserPage(page, f.email, f.name);
    await page.getByRole("button", { name: "Manually verify email" }).click();

    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(f.email)).toBeVisible(); // the full address, prominently
    await expect(dialog.getByText(/skips the proof that this person owns this mailbox/)).toBeVisible();
    const submit = dialog.getByRole("button", { name: "Yes, mark as verified" });
    await expect(submit).toBeDisabled(); // no reason yet
    await dialog.getByLabel(/Reason/).selectOption("other");
    await expect(submit).toBeDisabled(); // "Other" needs a note
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();

    await page.reload();
    await expect(page.getByRole("button", { name: "Manually verify email" })).toBeVisible();
    await page.goto(`/admin/users?q=${encodeURIComponent(f.email)}`);
    await expect(page.getByText("(unconfirmed)")).toBeVisible();
    await context.close();
  });

  test("verifies with a reason: recorded in the audit log, and the member gets in with a password THEY choose", async ({ browser }) => {
    const f = E2E_FIXTURES.pending;
    const { context, page } = await open(browser, "admin");
    await openUserPage(page, f.email, f.name);
    await page.getByRole("button", { name: "Manually verify email" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel(/Reason/).selectOption("guardian_confirmed");
    await dialog.getByRole("button", { name: "Yes, mark as verified" }).click();
    await expect(page.getByText(/E-mail address marked as verified/)).toBeVisible();

    await page.reload();
    await expect(page.getByRole("button", { name: "Manually verify email" })).toHaveCount(0);
    await page.goto(`/admin/users?q=${encodeURIComponent(f.email)}`);
    await expect(page.getByText("(unconfirmed)")).toHaveCount(0);

    await page.goto("/admin/audit?action=user.email_manually_verified");
    await expect(page.getByText(/reason: guardian_confirmed/)).toBeVisible();
    await expect(page.getByText(/previouslyVerified: false/)).toBeVisible();
    await expect(page.getByText(f.email)).toHaveCount(0);

    const member = await open(browser, "anon");
    // The password typed at sign-up was never tied to the mailbox, so verifying must not switch it on (H-3).
    await signIn(member.page, f.email);
    await expect(member.page.getByText(/don't match/)).toBeVisible();
    await member.page.goto("/forgot-password");
    await member.page.getByLabel("E-mail").fill(f.email);
    await member.page.getByRole("button", { name: "Send reset link" }).click();
    await expect(member.page.getByText("Check your inbox.")).toBeVisible();
    await member.page.goto(linkIn(await latestMail(f.email, /reset/i)));
    await member.page.getByLabel("New password").fill(NEW_PASSWORD);
    await member.page.getByRole("button", { name: "Save new password" }).click();
    await expect(member.page).toHaveURL(/\/sign-in\?notice=reset/);
    await signIn(member.page, f.email, NEW_PASSWORD);
    await expect(member.page).toHaveURL(/\/settings\?consent=required/); // and they confirm 13+ and the Terms themselves
    await member.context.close();
    await context.close();
  });

  test("is not offered for verified members, for staff, or for the admin's own account", async ({ browser }) => {
    const { context, page } = await open(browser, "admin");
    await openUserPage(page, "fan@e2e.test", "Fiona Fan"); // verified member
    await expect(page.getByRole("button", { name: "Manually verify email" })).toHaveCount(0);
    const staff = E2E_FIXTURES.pendingStaff; // unverified, but a moderator
    await openUserPage(page, staff.email, staff.name);
    await expect(page.getByText("(unconfirmed)")).toBeVisible();
    await expect(page.getByRole("button", { name: "Manually verify email" })).toHaveCount(0);
    await openUserPage(page, "admin@e2e.test", "Ada Admin");
    await expect(page.getByRole("button", { name: "Manually verify email" })).toHaveCount(0);
    await context.close();
  });
});

test.describe("who is refused", () => {
  test("members and moderators have no Add user or Manually verify controls", async ({ browser }) => {
    const f = E2E_FIXTURES.pendingCancel;
    const fan = await open(browser, "fan");
    expect((await fan.page.goto("/admin/users"))?.status()).toBe(404);
    await expect(fan.page.getByRole("button", { name: "Add user" })).toHaveCount(0);
    await fan.context.close();

    const mod = await open(browser, "mod");
    await mod.page.goto("/admin/users");
    await expect(mod.page.getByRole("heading", { name: "Users" })).toBeVisible();
    await expect(mod.page.getByRole("button", { name: "Add user" })).toHaveCount(0);
    await mod.page.goto("/admin/users?q=Cal+Cancel");
    await mod.page.getByRole("link", { name: f.name, exact: true }).click();
    await expect(mod.page.getByRole("heading", { level: 1, name: f.name })).toBeVisible();
    await expect(mod.page.getByRole("button", { name: "Manually verify email" })).toHaveCount(0);
    await mod.context.close();
  });

  test("the server actions themselves refuse anyone but an admin (called directly, not through the page)", async ({ browser, playwright }) => {
    const f = E2E_FIXTURES.pendingCancel;
    // 1. Capture the real action ids from the admin's own page. The requests are aborted, so nothing is executed.
    const admin = await open(browser, "admin");
    const ids: Record<string, string> = {};
    await admin.page.route("**/admin/users**", async (route) => {
      const id = route.request().headers()["next-action"];
      if (route.request().method() === "POST" && id) {
        ids[route.request().postData()?.includes("bypassEmailVerification") ? "create" : "verify"] = id;
        return route.abort();
      }
      return route.continue();
    });
    await openAddUser(admin.page);
    await fillAddUser(admin.page, { email: `probe-${stamp}@e2e.test`, name: "Probe Person" });
    await admin.page.getByRole("button", { name: "Create account" }).click();
    await openUserPage(admin.page, f.email, f.name);
    await admin.page.getByRole("button", { name: "Manually verify email" }).click();
    await admin.page.getByRole("dialog").getByLabel(/Reason/).selectOption("mail_not_arriving");
    await admin.page.getByRole("dialog").getByRole("button", { name: "Yes, mark as verified" }).click();
    await expect.poll(() => Object.keys(ids).sort().join()).toBe("create,verify");
    await admin.context.close();

    const payloads = {
      create: [{ email: `denied-${stamp}@e2e.test`, name: "Denied Person", password: TEMP, bypassEmailVerification: true, confirmEmail: `denied-${stamp}@e2e.test` }],
      verify: [{ userId: "does-not-matter", expectedEmail: f.email, reason: "mail_not_arriving", confirm: true }],
    } as const;
    const call = async (ctx: { post: (url: string, o: object) => Promise<{ text(): Promise<string> }> }, kind: "create" | "verify") =>
      (await ctx.post("/admin/users", { headers: { "next-action": ids[kind], "content-type": "text/plain;charset=UTF-8", origin: E2E_BASE_URL }, data: JSON.stringify(payloads[kind]) })).text();

    // 2. A member, a moderator and a signed-out caller are all refused, for both actions.
    for (const [who, expected] of [["fan", "FORBIDDEN"], ["mod", "FORBIDDEN"], ["anon", "UNAUTHENTICATED"]] as const) {
      const ctx = await playwright.request.newContext({ baseURL: E2E_BASE_URL, ...(who === "anon" ? {} : { storageState: authState(who) }) });
      for (const kind of ["create", "verify"] as const) {
        const body = await call(ctx, kind);
        expect(body, `${who} ${kind}`).toContain(`"code":"${expected}"`);
        expect(body, `${who} ${kind}`).not.toContain('"ok":true');
      }
      await ctx.dispose();
    }

    // 3. Nothing happened: no account was made, and the pending member is still unverified.
    const check = await open(browser, "admin");
    await check.page.goto(`/admin/users?q=${stamp}`);
    await expect(check.page.getByText(`denied-${stamp}@e2e.test`)).toHaveCount(0);
    await expect(check.page.getByText(`probe-${stamp}@e2e.test`)).toHaveCount(0);
    await check.page.goto(`/admin/users?q=${encodeURIComponent(f.email)}`);
    await expect(check.page.getByText("(unconfirmed)")).toBeVisible();
    await check.context.close();
  });
});
