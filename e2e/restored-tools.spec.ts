import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { EIGHT_BALL_ANSWERS } from "../lib/toys";

test.use({ contextOptions: { reducedMotion: "reduce" } });

async function open(page: Page, id: string, width = 1280) {
  await page.setViewportSize({ width, height: 800 });
  await page.goto(`/#${id}`, { waitUntil: "networkidle" });
  const panel = page.locator(`#${id}`);
  await expect(panel).toBeVisible();
  return panel;
}

async function expectAccessible(page: Page, id: string) {
  const { violations } = await new AxeBuilder({ page }).include(`#${id}`).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes[0].target}`)).toEqual([]);
}

async function downloadPng(page: Page, name: RegExp) {
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name }).click()]);
  const bytes = await readFile((await download.path())!);
  expect(bytes.subarray(1, 4).toString()).toBe("PNG");
  expect(bytes.length).toBeGreaterThan(20_000);
  return download.suggestedFilename();
}

test("Twin Quiz: seven answers give a result, a story card to download, and a retake", async ({ page }) => {
  const quiz = await open(page, "student-quiz");
  for (let n = 1; n <= 7; n++) {
    await expect(quiz.getByText(`Question ${n} / 7`)).toBeVisible();
    await quiz.getByRole("listitem").nth(3).getByRole("button").click();
    if (n === 1) {
      await quiz.getByRole("button", { name: "← Back" }).click();
      await expect(quiz.getByText("Question 1 / 7")).toBeVisible();
      await quiz.getByRole("listitem").nth(3).getByRole("button").click();
    }
  }
  await expect(quiz.getByText("100 percent")).toBeAttached();
  await expect(quiz.getByText("Level 99 Grandmaster Procrastinator")).toBeVisible();
  await expect(quiz.getByRole("img", { name: /Instagram Story card: Delusion Level 100%/ })).toBeVisible();
  expect(await downloadPng(page, /Download Image/)).toBe("grade-delusion-story-card.png");
  await expect(quiz.getByRole("link", { name: /real diagnostic quiz/ })).toHaveAttribute("href", /^https:\/\/quiz\.gradesolution\.com\.sg\/questions/);
  await expectAccessible(page, "student-quiz");
  await quiz.getByRole("button", { name: /Retake quiz/ }).click();
  await expect(quiz.getByText("Question 1 / 7")).toBeVisible();
});

test("Certificate: draws the typed name, downloads it, and never sends it anywhere", async ({ page }) => {
  const sent: string[] = [];
  page.on("request", (r) => sent.push(`${r.url()} ${r.postData() ?? ""}`));
  const cert = await open(page, "certificate");
  await cert.getByLabel(/Name or nickname/).fill("  Zebra   Larry  ");
  await cert.getByLabel("Pick your excuse").selectOption({ label: "I revised the wrong topic" });
  await cert.getByRole("button", { name: /Generate certificate/ }).click();
  await expect(cert.getByRole("img", { name: "Certificate of Delusion for Zebra Larry: “I revised the wrong topic”" })).toBeVisible();
  expect(await downloadPng(page, /Download certificate/)).toBe("certificate-of-delusion.png");
  expect(sent.filter((s) => /Zebra/i.test(s))).toEqual([]);
  await expectAccessible(page, "certificate");

  await cert.getByLabel(/Name or nickname/).fill("");
  await cert.getByRole("button", { name: /Regenerate certificate/ }).click();
  await expect(cert.getByRole("img", { name: /Certificate of Delusion for Anonymous Legend/ })).toBeVisible();
});

test("Dust-O-Meter: the sliders drive the score, and done can never exceed bought", async ({ page }) => {
  const dust = await open(page, "dust-o-meter");
  const bought = dust.getByLabel("Pages of TYS bought");
  const done = dust.getByLabel("Pages actually done");
  await bought.fill("800");
  await done.fill("0");
  await expect(dust.getByText("Certified Dust Farmer")).toBeVisible();
  await done.fill("800");
  await expect(dust.getByText("Weirdly Productive")).toBeVisible();
  await bought.fill("100");
  await done.fill("900");
  await expect(done).toHaveValue("100");
  await done.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(done).toHaveValue("90");
  await bought.fill("0");
  await expect(dust.getByText("Nothing Bought")).toBeVisible();
  await expectAccessible(page, "dust-o-meter");
});

test("Magic 8 Ball: each shake gives a new answer from the list", async ({ page }) => {
  const ball = await open(page, "eight-ball");
  const answer = ball.getByRole("status");
  await expect(answer).toContainText("Ask, and the ball shall judge you.");
  let previous = "";
  for (let i = 0; i < 6; i++) {
    await ball.getByRole("button", { name: "Shake the exam magic 8-ball" }).press("Enter");
    const text = (await answer.innerText()).trim();
    expect(EIGHT_BALL_ANSWERS).toContain(text);
    expect(text).not.toBe(previous);
    previous = text;
  }
  await expectAccessible(page, "eight-ball");
});

test("Magic 8 Ball shakes before answering when motion is allowed", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const ball = await open(page, "eight-ball");
  await ball.getByRole("button", { name: "Shake the exam magic 8-ball" }).click();
  await expect(ball.locator(".ball-shake")).toBeAttached();
  await expect(ball.getByRole("status")).toContainText("Consulting the cher spirits…");
  await expect(ball.locator(".ball-shake")).toHaveCount(0);
});

for (const id of ["student-quiz", "certificate", "eight-ball", "dust-o-meter"]) {
  test(`/#${id} survives a refresh and shows its tool on a phone`, async ({ page }) => {
    const panel = await open(page, id, 390);
    await page.reload({ waitUntil: "networkidle" });
    await expect(panel).toBeVisible();
    await expect(panel.getByRole("heading", { level: 3 })).toBeInViewport();
  });
}

test("back and forward move between the restored tools", async ({ page }) => {
  await open(page, "certificate");
  await page.getByRole("tab", { name: /Magic 8 Ball/ }).click();
  await page.getByRole("tab", { name: /Dust-O-Meter/ }).click();
  await page.goBack();
  await expect(page.locator("#eight-ball")).toBeVisible();
  await page.goBack();
  await expect(page.locator("#certificate")).toBeVisible();
  await page.goForward();
  await expect(page.locator("#eight-ball")).toBeVisible();
});
