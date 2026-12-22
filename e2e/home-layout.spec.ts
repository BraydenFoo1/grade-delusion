import { expect, test, type Page } from "@playwright/test";

// Layout regressions on the public home page.
test.use({ contextOptions: { reducedMotion: "reduce" } });

async function openHome(page: Page, width: number) {
  await page.setViewportSize({ width, height: 768 });
  await page.goto("/", { waitUntil: "networkidle" });
}

test("home page does not scroll sideways on a 320px phone", async ({ page }) => {
  await openHome(page, 320);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBe(0);
});

for (const width of [1024, 1280]) {
  test(`navbar stays on one line and clear of the hero at ${width}px`, async ({ page }) => {
    await openHome(page, width);
    const nav = page.getByRole("navigation", { name: "Main" });
    for (const link of await nav.getByRole("link").filter({ visible: true }).all()) {
      expect((await link.boundingBox())!.height, await link.innerText()).toBeLessThanOrEqual(48);
    }
    const navBox = (await nav.boundingBox())!;
    const badge = (await page.getByText("Now accepting delusional students").boundingBox())!;
    expect(navBox.y + navBox.height).toBeLessThanOrEqual(badge.y);
  });
}

test("hero verdict stamps are not clipped at 1024px", async ({ page }) => {
  await openHome(page, 1024);
  const clipped = () =>
    page.evaluate(() =>
      [...document.querySelectorAll("#top .stamp")]
        .filter((el) => el.getBoundingClientRect().right > document.documentElement.clientWidth)
        .map((el) => el.textContent),
    );
  await expect.poll(clipped).toEqual([]);
});

test("footer credit line is complete", async ({ page }) => {
  await openHome(page, 1280);
  await expect(page.getByRole("contentinfo")).toContainText(
    "All parts of this website have been manually coded by Grade Delusion and Website Builder.",
  );
});

test("the handwritten meme note does not cover the exam paper at 320px", async ({ page }) => {
  await openHome(page, 320);
  const note = page.getByText("the ONE page I skipped");
  await note.scrollIntoViewIfNeeded();
  const paper = (await page.getByText("FINAL EXAM — PAPER 1").locator("..").boundingBox())!;
  expect((await note.boundingBox())!.y).toBeGreaterThanOrEqual(paper.y + paper.height);
});
