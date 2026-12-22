import { expect, test } from "@playwright/test";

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
    await expect(page.getByText("Last updated: 22 December 2026")).toBeVisible();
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
