import { expect, test, type Browser, type Page } from "@playwright/test";
import { E2E_BASE_URL, E2E_PASSWORD, type E2EUserKey } from "./constants";
import { authState, registerAndVerify, signIn, uniqueText } from "./helpers";

// Submissions go through the Community feature only. The policies and the site must say the same.

test("Terms: submissions are made in the Community, and email submissions are not accepted", async ({ page }) => {
  await page.goto("/terms");
  const article = page.getByRole("article");
  await expect(article).toContainText("Community submissions must be made through the official Community feature");
  await expect(article).toContainText("Submissions sent by email are not accepted as community submissions and may not be reviewed or published.");
  await expect(article).not.toContainText("When you email us a meme");
  // The licence for community posts is unchanged, and earlier emailed content keeps its protections.
  await expect(article).toContainText("a free, non-exclusive permission to display, crop and share it in the community and on our social media for as long as it is up");
  await expect(article).toContainText("If you emailed us content before this change");
  await expect(page.locator("h2#submissions")).toBeVisible();
});

test("Privacy: describes platform submissions and keeps email for enquiries and data requests", async ({ page }) => {
  await page.goto("/privacy");
  const article = page.getByRole("article");
  await expect(article).toContainText("We do not accept community submissions by email");
  await expect(article).toContainText("the category you chose");
  await expect(article).toContainText("A moderator reads it before anyone else can see it");
  await expect(article).toContainText("You are still welcome to email us");
  await expect(article).not.toContainText("send a meme for us to feature");
  await expect(article).not.toContainText("consider your submission");
  await expect(article.getByRole("link", { name: "gradedelusion.sg@gmail.com" }).first()).toBeVisible();
  await expect(article).toContainText("Data request");
});

for (const [path, title] of [
  ["/privacy", "Privacy Policy · Grade Delusion"],
  ["/terms", "Terms of Use · Grade Delusion"],
]) {
  test(`${path} keeps its title and canonical, and shows the new date`, async ({ page }) => {
    await page.goto(path);
    await expect(page).toHaveTitle(title);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", `https://gradedelusion.tech${path}`);
    await expect(page.getByText("Last updated: 24 December 2026")).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
  });
}

test("the home page sends submissions to the Community, not to email", async ({ page }) => {
  await page.goto("/");
  const socials = page.locator("#socials");
  await expect(socials.getByRole("link", { name: "Post it in the community" })).toHaveAttribute("href", "/community");
  await expect(socials.locator('a[href^="mailto:"]')).toHaveCount(0);
  // Email stays available for general enquiries.
  await expect(page.getByRole("contentinfo").getByRole("link", { name: "Contact", exact: true })).toHaveAttribute("href", /^mailto:/);
});

test("llms.txt does not offer email for submissions", async ({ request }) => {
  const text = await (await request.get("/llms.txt")).text();
  expect(text).not.toMatch(/content submissions/i);
  expect(text).toContain("Community submissions are made on the Community page, not by email.");
});

test("Terms: earlier email contributors keep their permissions and the takedown process", async ({ page }) => {
  await page.goto("/terms");
  const article = page.getByRole("article");
  await expect(article).toContainText("the free, non-exclusive permission you gave us to post, crop, caption and share it on our website and social media still applies");
  await expect(article).toContainText("The same takedown process applies");
  await expect(article).toContainText("we'll remove it from our website and accounts within 30 days");
});

test("under 13s are not offered an account or submissions by way of parental permission", async ({ page }) => {
  await page.goto("/terms");
  await expect(page.getByRole("article")).toContainText("you must be 13 or older to submit. A parent or guardian's permission does not change that.");
  await page.goto("/privacy");
  const article = page.getByRole("article");
  await expect(article).toContainText("you may not create an account or submit through the Community, and a parent or guardian's permission does not change that");
  await expect(article).not.toContainText("sending us anything");
});

test("Privacy: retention is split between community posts, earlier email submissions and enquiries", async ({ page }) => {
  await page.goto("/privacy");
  const article = page.getByRole("article");
  for (const heading of ["Community submissions and accounts", "Content emailed to us before this change", "General enquiries and data requests"])
    await expect(article.getByRole("heading", { level: 3, name: heading })).toBeVisible();
  await expect(article).toContainText("Reports you made about other people's content stay for moderators, without the link to your account");
});

test("Terms: spelling is fixed and every font, including Literata, is credited with its licence", async ({ page, request }) => {
  await page.goto("/terms");
  const article = page.getByRole("article");
  await expect(article).not.toContainText(/forsee|wbesite/i);
  await expect(article).toContainText("If we foresee any of these");
  await expect(article).toContainText("misusing the website");
  const credit = article.getByRole("listitem").filter({ hasText: "Literata" });
  await expect(credit).toContainText("The Literata Project Authors");
  expect((await request.get((await credit.getByRole("link").getAttribute("href"))!)).status()).toBe(200);
});

// Matches what the app enforces in deleteOwnPost and deleteOwnComment.
const DELETE_RULE = "You can delete your own post at any time, except while a report about it is open or after moderators have removed it.";

test("Terms section 4 states when you can delete your own post", async ({ page }) => {
  await page.goto("/terms");
  const takedown = page.locator("h2#submissions ~ ul").first().getByRole("listitem").filter({ hasText: "Takedown any time." });
  await expect(takedown).toContainText(DELETE_RULE);
  await expect(takedown).toContainText("remove it from our website and accounts within 30 days");
  await expect(takedown).not.toContainText("delete your own post in the app");
});

test("Terms section 5 states the same rule, and applies it to comments", async ({ page }) => {
  await page.goto("/terms");
  const leaving = page.getByRole("article").getByRole("paragraph").filter({ hasText: "Leaving." });
  await expect(leaving).toContainText(DELETE_RULE);
  await expect(leaving).toContainText("The same applies to your comments.");
  await expect(leaving).toContainText("You can delete your whole account in the app whenever you like.");
  await expect(leaving).not.toContainText("posts and comments, or your whole account");
});

// Matches createComment: only posts are reviewed first (comments default to "visible" in lib/db/schema.ts).
test("the site says that posts are reviewed first and comments are not", async ({ page }) => {
  await page.goto("/terms");
  await expect(page.getByRole("article")).toContainText("Comments are not reviewed first");
  await page.goto("/privacy");
  await expect(page.getByRole("article")).toContainText("Comments are not reviewed first");
  await expect(page.getByRole("complementary", { name: "Summary" })).toContainText(/Comments are not:.*straight away/);
  await page.goto("/community");
  await expect(page.getByRole("complementary", { name: "How posts get here" })).toContainText(/Comments appear straight away/);
});

// The data itself is pinned against the real integration in tests/auth/dash-disclosure.test.ts.
test("Privacy: names Better Auth Dash, what it receives, when and why, and makes no promise about how long it keeps it", async ({ page }) => {
  await page.goto("/privacy");
  const article = page.getByRole("article");
  await expect(page.getByRole("heading", { level: 3, name: "Sign-in records sent to Better Auth" })).toBeVisible();
  for (const text of ["Better Auth Dash", "monitor sign-in activity", "fails to sign in", "when an account is deleted", "display name, e-mail address and account ID", "ID for the sign-in session", "IP address and the country", "even if it has no account here", "does not automatically delete records already sent to Better Auth", "doesn't give one fixed period"])
    await expect(article).toContainText(text);
  await expect(page.getByRole("complementary", { name: "Summary" })).toContainText("Better Auth, receives a record of sign-in activity");
});

test("Privacy: names each thing a public profile shows", async ({ page }) => {
  await page.goto("/privacy");
  const article = page.getByRole("article");
  for (const shown of ["the date you joined", "how many of your posts have been approved", "how many reactions they have received in total", "If you are a moderator or an admin, it shows that too"])
    await expect(article).toContainText(shown);
  await expect(article).not.toContainText("Nothing else.");
});

test("the site does not claim that every community post is by a student", async ({ page }) => {
  await page.goto("/community");
  await expect(page.getByRole("main")).toContainText(/Our team posted/);
  await expect(page.getByRole("main")).not.toContainText("real students");
  await expect(page.locator('meta[name="description"]')).not.toHaveAttribute("content", /real students/);
  await page.goto("/terms");
  await expect(page.getByRole("article")).not.toContainText("written by members, not by us");
});

test("suspended members are told what stays public and how to get their account deleted", async ({ page }) => {
  await page.goto("/privacy");
  await expect(page.getByRole("article")).toContainText(/hidden while your account is suspended or banned, but posts and comments .* stay up under your display name/);
  await expect(page.getByRole("complementary", { name: "Summary" })).toContainText(/If your account is suspended, email us/);
  // The email route that promise relies on.
  await expect(page.getByRole("article")).toContainText("We'll complete it within 30 days");
  await page.goto("/terms");
  await expect(page.getByRole("article")).toContainText(/If your account is suspended, email us/);
});

// The behaviour behind the wording above, seen by a signed-out visitor. One throwaway member in the local test database,
// deleted again at the end so the feed is as later specs expect it.
test.describe("what visitors can see matches the policies", () => {
  test.describe.configure({ mode: "serial" });

  const NAME = "Priya Policy";
  const BIO = "Reads the small print. Skips the textbook.";
  const email = `priya-${Date.now()}@e2e.test`;
  const post = uniqueText("Priya's plan");
  const ownComment = "I stand by this plan";
  let userId = "";
  let postId = "";

  async function as(browser: Browser, who: E2EUserKey | "visitor", run: (page: Page) => Promise<void>) {
    const context = await browser.newContext({ baseURL: E2E_BASE_URL, ...(who === "visitor" ? {} : { storageState: authState(who) }) });
    await run(await context.newPage());
    await context.close();
  }
  async function comment(page: Page, text: string) {
    await page.goto(`/community/${postId}`);
    await page.getByLabel("Write a comment").fill(text);
    await page.getByRole("button", { name: "Comment", exact: true }).click();
    await expect(page.getByText(text)).toBeVisible();
  }

  test("a member with a bio gets a post approved", async ({ browser }) => {
    // Its own IP: the other specs already use up the hourly sign-up allowance of the default one.
    const context = await browser.newContext({ baseURL: E2E_BASE_URL, extraHTTPHeaders: { "x-forwarded-for": "198.51.100.79" } });
    const page = await context.newPage();
    await registerAndVerify(page, NAME, email);
    userId = await page.evaluate(async () => (await (await fetch("/api/auth/get-session")).json()).user.id);
    await page.goto("/settings");
    await page.getByLabel("Bio (optional)").fill(BIO);
    await page.getByRole("button", { name: "Save profile" }).click();
    await expect(page.getByText("Profile saved.")).toBeVisible();
    await page.goto("/submit");
    await page.getByLabel("Your delusion").fill(post);
    await page.getByRole("button", { name: "Send for review" }).click();
    await expect(page.getByText("Sent for review.")).toBeVisible();

    await as(browser, "mod", async (mod) => {
      await mod.goto("/admin/queue");
      const card = mod.getByRole("listitem").filter({ hasText: post });
      await card.getByRole("button", { name: "Approve", exact: true }).click();
      await expect(card.getByText("Approved. It's live now.")).toBeVisible();
    });

    const feed = await (await page.request.get(`/api/community/posts?q=${encodeURIComponent(post)}`)).json();
    expect(feed.total).toBe(1);
    postId = feed.items[0].id;
    await comment(page, ownComment);
    await context.close();
  });

  test("a new comment is public straight away, with no moderator involved", async ({ browser }) => {
    const text = `Unreviewed comment ${Date.now()}`;
    await as(browser, "fan", (page) => comment(page, text));
    await as(browser, "visitor", async (page) => {
      await page.goto(`/community/${postId}`);
      await expect(page.getByText(text)).toBeVisible();
    });
  });

  // The WHOLE profile header is matched, start to end: showing anything new there fails this test until the Privacy
  // Policy's list ("Your profile page") is updated too.
  test("a public profile shows exactly what the Privacy Policy lists", async ({ browser }) => {
    const stats = String.raw`\d+ delusions? · \d+ reactions? received · joined \d{1,2} \w+ \d{4}`;
    let adminId = "";
    await as(browser, "admin", async (page) => {
      adminId = (await (await page.request.get("/api/auth/get-session")).json()).user.id;
    });
    await as(browser, "visitor", async (page) => {
      const header = page.getByRole("main").locator("header");
      await page.goto(`/u/${userId}`);
      await expect(header).toHaveText(new RegExp(`^PP\\s*${NAME}\\s*${stats}\\s*${BIO.replace(/\./g, "\\.")}$`));
      expect(await page.content()).not.toContain(email);

      // Staff: the role as well, and no bio line when there is no bio.
      await page.goto(`/u/${adminId}`);
      await expect(header).toHaveText(new RegExp(`^AA\\s*Ada Admin\\s*admin\\s*${stats}$`));
    });
  });

  test("suspending a member hides the profile but leaves their public post and comment up under their name", async ({ browser }) => {
    await as(browser, "admin", async (page) => {
      await page.goto(`/admin/users/${userId}`);
      await page.getByLabel("Reason (the user is told)").fill("Testing the policy wording");
      await page.getByRole("button", { name: "Suspend account" }).click();
      await expect(page.getByText(/Suspended until/)).toBeVisible();
    });
    await as(browser, "visitor", async (page) => {
      expect((await page.goto(`/u/${userId}`))?.status()).toBe(404);
      expect((await page.goto(`/community/${postId}`))?.status()).toBe(200);
      const main = page.getByRole("main");
      await expect(main.getByRole("article")).toContainText(post);
      await expect(main.getByRole("article")).toContainText(NAME);
      await expect(main.getByText(ownComment)).toBeVisible();
      await expect(main.getByRole("link", { name: NAME })).toHaveCount(2); // on the post and on the comment
    });
  });

  // Test clean-up only. For a real request from a suspended member, never restore the account just so it can be deleted.
  test("clean-up: the throwaway member and their post are removed again", async ({ browser }) => {
    await as(browser, "admin", async (page) => {
      await page.goto(`/admin/users/${userId}`);
      await page.getByRole("button", { name: "Restore this account" }).click();
      await expect(page.getByRole("button", { name: "Suspend account" })).toBeVisible();
    });
    await as(browser, "visitor", async (page) => {
      await signIn(page, email);
      await expect(page).toHaveURL(/\/dashboard/);
      await page.goto("/settings");
      await page.getByRole("button", { name: "Delete my account…" }).click();
      await page.getByLabel("Enter your password to confirm").fill(E2E_PASSWORD);
      await page.getByLabel(/I understand my account/).check();
      await page.getByRole("button", { name: "Delete everything" }).click();
      await expect(page).toHaveURL(/\/sign-in\?notice=deleted/);
      expect((await page.goto(`/community/${postId}`))?.status()).toBe(404);
    });
  });
});
