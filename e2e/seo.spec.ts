import AxeBuilder from "@axe-core/playwright";
import { expect, test, type APIRequestContext } from "@playwright/test";

// What search engines and AI crawlers read in the HTML, plus the behaviour those fixes must not break.
test.use({ contextOptions: { reducedMotion: "reduce" } });

const MEMES = ["ONE page", "This topic is very important", "Who is this paper for", "calculated your expected grade", "embarrassing thing you said", "Group project:"];
const TOOLS = ["test", "student-quiz", "levels", "generator", "certificate", "eight-ball", "dust-o-meter", "countdown"];

/** The server's HTML as text, without scripts, so only real markup is searched. */
async function markup(request: APIRequestContext, path: string) {
  const html = await (await request.get(path)).text();
  return html.replace(/<script[\s\S]*?<\/script>/g, "");
}
const text = (html: string) => html.replace(/<[^>]*>/g, "").replace(/&#x27;/g, "'").replace(/&quot;/g, '"');

test("all six memes are in the initial HTML", async ({ request }) => {
  const page = text(await markup(request, "/"));
  for (const meme of MEMES) expect(page, meme).toContain(meme);
});

test("the feed still starts with two memes, loads the rest and filters", async ({ page }) => {
  await page.goto("/");
  const shown = page.locator("#feed article").filter({ visible: true });
  await expect(shown).toHaveCount(2);
  await page.getByRole("button", { name: /Load more delusions/ }).click();
  await expect(shown).toHaveCount(6);
  await page.getByRole("button", { name: "#results" }).click();
  await expect(shown).toHaveCount(1);
});

test("without JavaScript every meme is readable and there is no dead Load more button", async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto("/");
  await expect(page.locator("#feed article").filter({ visible: true })).toHaveCount(6);
  await expect(page.getByRole("button", { name: /Load more delusions/ })).toBeHidden();
  await context.close();
});

for (const path of ["/", "/blog"]) {
  test(`${path}: the main heading is the first heading in the HTML`, async ({ request }) => {
    const html = await markup(request, path);
    expect(html.match(/<h[1-6]\b/)?.[0]).toBe("<h1");
    expect(text(html)).not.toContain("You have achieved");
  });
}

test("headings read as separate words", async ({ request }) => {
  expect(text(await markup(request, "/"))).toContain("Join the delusion.");
});

test("the trademark secret still opens, takes focus, closes and reopens", async ({ page }) => {
  await page.goto("/");
  const trademark = page.getByRole("button", { name: "Trademark" });
  const dialog = page.getByRole("dialog", { name: "Congratulations. You have achieved absolute delusion." });
  for (let round = 0; round < 2; round++) {
    for (let i = 0; i < 5; i++) await trademark.click();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
    await expect(dialog.getByText("There is no prize.")).toBeVisible();
    const { violations } = await new AxeBuilder({ page }).include("dialog").withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
    expect(violations.map((v) => v.id)).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  }
});

test("the sign-in page does not preload the home page's scripts", async ({ page }) => {
  const scripts: Promise<string>[] = [];
  page.on("response", (r) => {
    if (r.url().endsWith(".js")) scripts.push(r.text());
  });
  await page.goto("/sign-in", { waitUntil: "networkidle" });
  // The footer link is in view on a tall screen, which is when Next would preload it.
  await page.getByRole("contentinfo").getByRole("link", { name: "Home" }).scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
  expect((await Promise.all(scripts)).filter((body) => body.includes("Delusion-O-Matic"))).toHaveLength(0);
  await page.getByRole("contentinfo").getByRole("link", { name: "Home" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Delusion");
});

test("llms.txt links all eight tools, and every link lands on a real one", async ({ request }) => {
  const llms = await (await request.get("/llms.txt")).text();
  const home = await markup(request, "/");
  for (const id of TOOLS) {
    expect(llms, id).toContain(`(https://gradedelusion.tech/#${id}):`);
    expect(home, id).toContain(`id="${id}"`);
  }
  expect(llms).not.toContain("www.gradedelusion.tech");
});
