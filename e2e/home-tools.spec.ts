import { expect, test, type Page } from "@playwright/test";

// The home page tools tabs, section order and the navigation shared by the public pages.
test.use({ contextOptions: { reducedMotion: "reduce" } });

const TABS = ["test", "student-quiz", "levels", "generator", "certificate", "eight-ball", "dust-o-meter", "countdown"] as const;
const NAME = {
  test: /Delusion Test/,
  "student-quiz": /Twin Quiz/,
  levels: /Delusion Levels/,
  generator: /Delusion-O-Matic/,
  certificate: /Certificate/,
  "eight-ball": /Magic 8 Ball/,
  "dust-o-meter": /Dust-O-Meter/,
  countdown: /Exam Countdown/,
};

async function open(page: Page, path: string, width = 1280) {
  await page.setViewportSize({ width, height: 800 });
  await page.goto(path, { waitUntil: "networkidle" });
}

const tab = (page: Page, id: (typeof TABS)[number]) => page.getByRole("tab", { name: NAME[id] });

async function expectActive(page: Page, id: (typeof TABS)[number]) {
  await expect(tab(page, id)).toHaveAttribute("aria-selected", "true");
  for (const other of TABS) await expect(page.locator(`#${other}`)).toBeVisible({ visible: other === id });
}

test("the delusion test is the tool open by default", async ({ page }) => {
  await open(page, "/");
  await expectActive(page, "test");
});

for (const id of TABS) {
  test(`/#${id} opens that tool and brings it into view`, async ({ page }) => {
    await open(page, `/#${id}`);
    await expectActive(page, id);
    await expect(tab(page, id)).toBeInViewport();
  });
}

test("switching tabs does not reload, and back and forward follow the hash", async ({ page }) => {
  await open(page, "/");
  await page.evaluate(() => Object.assign(window, { stillHere: true }));
  await tab(page, "generator").click();
  await expect(page).toHaveURL(/#generator$/);
  await tab(page, "levels").click();
  await expectActive(page, "levels");
  await page.goBack();
  await expectActive(page, "generator");
  await page.goBack();
  await expectActive(page, "test");
  await page.goForward();
  await expectActive(page, "generator");
  expect(await page.evaluate(() => "stillHere" in window)).toBe(true);
});

test("tabs work from the keyboard", async ({ page }) => {
  await open(page, "/");
  await tab(page, "test").focus();
  await page.keyboard.press("ArrowRight");
  await expect(tab(page, "student-quiz")).toBeFocused();
  await expectActive(page, "student-quiz");
  await page.keyboard.press("End");
  await expectActive(page, "countdown");
  await page.keyboard.press("Home");
  await expectActive(page, "test");
});

test("a tool keeps its progress while another is open", async ({ page }) => {
  await open(page, "/#test");
  await page.getByRole("button", { name: /Months before/ }).click();
  await expect(page.getByText("Question 2 / 5")).toBeVisible();
  await tab(page, "levels").click();
  await tab(page, "test").click();
  await expect(page.getByText("Question 2 / 5")).toBeVisible();
});

test("every tool tab is on screen on a 320px phone", async ({ page }) => {
  await open(page, "/#tools", 320);
  for (const id of TABS) {
    const box = (await tab(page, id).boundingBox())!;
    expect(box.x, id).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, id).toBeLessThanOrEqual(320);
  }
});

test("the Am I delusional button opens the test from another tool", async ({ page }) => {
  await open(page, "/#countdown", 1024);
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Am I delusional?" }).click();
  await expectActive(page, "test");
});

test("home sections come in the agreed order, with two memes before Load more", async ({ page }) => {
  await open(page, "/");
  const ids = await page.locator("main > section[id]").evaluateAll((els) => els.map((el) => el.id));
  expect(ids).toEqual(["top", "tools", "feed", "community", "what", "about", "explore", "socials"]);
  const shown = page.locator("#feed article").filter({ visible: true });
  await expect(shown).toHaveCount(2);
  await page.getByRole("button", { name: /Load more delusions/ }).click();
  await expect(shown).toHaveCount(6);
});

for (const path of ["/student-memes", "/blog", "/blog/last-minute-study-guide", "/privacy"]) {
  test(`${path} has the shared mobile menu`, async ({ page }) => {
    await open(page, path, 390);
    await page.getByRole("button", { name: "Open menu" }).click();
    const nav = page.locator("#mobile-menu");
    for (const name of ["Home", "Memes", "Tools", "Community", "About", "Am I delusional?"])
      await expect(nav.getByRole("link", { name, exact: true })).toBeVisible();
    await nav.getByRole("link", { name: "Tools", exact: true }).click();
    await expect(page).toHaveURL(/\/#tools$/);
  });
}

for (const [id, control] of [["test", /Months before/], ["countdown", /PSLE/], ["generator", /Give me a delusion/]] as const) {
  test(`/#${id} on a phone shows the tool without scrolling`, async ({ page }) => {
    await open(page, `/#${id}`, 390);
    const target = page.locator(`#${id}`).getByRole(id === "countdown" ? "tab" : "button", { name: control });
    // Opacity is inherited visually but not by computed style, so multiply it up the tree.
    await expect
      .poll(() =>
        target.evaluate((el) => {
          let shown = 1;
          for (let n: Element | null = el; n; n = n.parentElement) shown *= Number(getComputedStyle(n).opacity);
          return shown;
        }),
      )
      .toBe(1);
  });
}

for (const id of TABS) {
  test(`/#${id} fits a 320px phone`, async ({ page }) => {
    await open(page, `/#${id}`, 320);
    const panel = page.locator(`#${id}`);
    await expect(panel).toBeVisible();
    // Nothing may stick out of the screen, including content an outer box would quietly cut off.
    const sticking = await panel.evaluate((el) =>
      [...el.querySelectorAll("button, label, p, h3, h4")]
        .filter((n) => !n.closest('[role="radiogroup"]') && n.getBoundingClientRect().right > 320)
        .map((n) => n.textContent!.slice(0, 40)),
    );
    expect(sticking).toEqual([]);
  });
}
