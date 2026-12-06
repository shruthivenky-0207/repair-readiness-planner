import { expect, test, type Page } from "@playwright/test";

// Regression checks for the Disruption Lab redesign. Each test names the glitch it guards against.

async function openLab(page: Page, query = "") {
  await page.goto(`/?view=lab${query}`);
  await expect(page.getByTestId("qty-transfer")).toHaveText("3");
  await expect(page.getByTestId("run-line")).toHaveAttribute("data-loading", "false");
}

test("full path: select a bay, trace the kit, compare, jump, add donor, reset", async ({ page }) => {
  await openLab(page);
  // a waiting bay opens the kit trace with each option's ready day for that job
  await expect(page.getByTestId("bay-PRR-J3")).toHaveAttribute("data-status", "waiting");
  await page.getByTestId("bay-PRR-J3").click();
  await expect(page.getByTestId("job-trace")).toContainText("PRR-J3: kit missing on day 0");
  await expect(page.getByTestId("trace-wait")).toContainText("due day 2, now day 7");
  await expect(page.getByTestId("trace-transfer")).toContainText("3 kits from Cedar Hollow");
  await expect(page.getByTestId("trace-transfer")).toContainText("day 1");
  await page.getByTestId("trace-kit").click();
  await expect(page.getByTestId("scene")).toHaveAttribute("data-view", "network");

  // transfer against expedite, paused on the first decision difference
  await page.getByTestId("mode-compare").click();
  await page.getByTestId("play-toggle").click();
  await page.getByTestId("jump-difference").click();
  await expect(page.getByTestId("play-toggle")).toHaveAttribute("aria-label", "Play replay");
  await expect(page.getByTestId("day-label")).toHaveText(/^Day 0 of/);
  await expect(page.getByTestId("difference-panel")).toBeVisible();

  // inspect: bays that expedite readies sooner than transfer
  await page.getByTestId("inspect-jobs").click();
  await expect(page.getByTestId("bay-PRR-J5")).toHaveClass(/\bhi\b/);
  await expect(page.getByTestId("bay-PRR-J1")).not.toHaveClass(/\bhi\b/);

  // the donor repair reserves one more kit: 6 on hand - 3 committed - 1 protected = 2
  await page.getByTestId("add-donor-repair").click();
  await expect(page.getByTestId("donor-feasible")).toContainText("2 kits");
  await expect(page.getByTestId("label-SC-CDH")).toContainText("6 on hand − 3 committed − 1 protected = 2 transferable");
  await expect(page.getByTestId("qty-transfer")).toHaveText("2");
  await expect(page.getByTestId("recommendation-change")).toContainText("from Transfer to Expedite");

  // reset returns to the fixture and stops playback
  await page.getByTestId("play-toggle").click();
  await page.getByTestId("load-interview").click();
  await expect(page.getByTestId("qty-transfer")).toHaveText("3");
  await expect(page.getByTestId("play-toggle")).toHaveAttribute("aria-label", "Play replay");
  await expect(page.getByTestId("day-label")).toHaveText(/^Day 0 of/);
  await expect(page.getByTestId("mode-single")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("add-donor-repair")).toHaveText(/Add donor repair/);
});

test("bays change only on the recorded reservation day", async ({ page }) => {
  await openLab(page);
  await page.getByTestId("option-transfer").click();
  await expect(page.getByTestId("bay-PRR-J2")).toHaveAttribute("data-status", "waiting");
  await page.getByTestId("scrubber").fill("0.95");
  await expect(page.getByTestId("bay-PRR-J2")).toHaveAttribute("data-status", "waiting");
  await page.getByTestId("scrubber").fill("1");
  await expect(page.getByTestId("bay-PRR-J2")).not.toHaveAttribute("data-status", "waiting");
  // transfer covers three jobs on day 1; the last two wait for the late shipment
  await expect(page.getByTestId("bay-PRR-J6")).toHaveAttribute("data-status", "waiting");
});

test("glitch: timeline markers on the same day were stacked and unclickable", async ({ page }) => {
  await openLab(page);
  const marks = page.getByTestId("tl-marker");
  const days = await marks.evaluateAll((els) => els.map((e) => e.getAttribute("data-day")));
  expect(new Set(days).size).toBe(days.length);
  for (let i = 0; i < days.length; i++) {
    await marks.nth(i).click();
    await expect(page.getByTestId("day-label")).toHaveText(new RegExp(`^Day ${days[i]} of`));
  }
});

test("glitch: donor button width changed and shifted the controls", async ({ page }) => {
  await openLab(page);
  const before = await page.getByTestId("load-interview").boundingBox();
  await page.getByTestId("add-donor-repair").click();
  await expect(page.getByTestId("add-donor-repair")).toHaveText(/Remove donor repair/);
  const after = await page.getByTestId("load-interview").boundingBox();
  expect(after!.x).toBe(before!.x);
});

test("glitch: Space on a focused button also toggled playback", async ({ page }) => {
  await openLab(page);
  await page.getByTestId("option-expedite").focus();
  await page.keyboard.press("Space");
  await expect(page.getByTestId("option-expedite")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("play-toggle")).toHaveAttribute("aria-label", "Play replay");
  // Space with nothing focused still plays
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("Space");
  await expect(page.getByTestId("play-toggle")).toHaveAttribute("aria-label", "Pause replay");
});

test("glitch: scrubbing during playback kept playing", async ({ page }) => {
  await openLab(page);
  await page.getByTestId("play-toggle").click();
  await expect(page.getByTestId("play-toggle")).toHaveAttribute("aria-label", "Pause replay");
  await page.getByTestId("scrubber").fill("4");
  await expect(page.getByTestId("play-toggle")).toHaveAttribute("aria-label", "Play replay");
  await expect(page.getByTestId("day-label")).toHaveText(/^Day 4 of/);
});

test("glitch: leaving the tab reset the Lab", async ({ page }) => {
  await openLab(page);
  await page.getByTestId("add-donor-repair").click();
  await expect(page.getByTestId("qty-transfer")).toHaveText("2");
  await page.getByTestId("option-expedite").click();
  await page.getByTestId("tab-replenishment").click();
  await page.getByTestId("tab-lab").click();
  await expect(page.getByTestId("add-donor-repair")).toHaveText(/Remove donor repair/);
  await expect(page.getByTestId("qty-transfer")).toHaveText("2");
  await expect(page.getByTestId("option-expedite")).toHaveAttribute("aria-pressed", "true");
});

test("rapid donor clicks settle on the last input with one run identity", async ({ page }) => {
  await openLab(page);
  for (let i = 0; i < 5; i++) await page.getByTestId("add-donor-repair").click();
  await expect(page.getByTestId("run-line")).toHaveAttribute("data-loading", "false");
  // five toggles leave the donor repair on
  await expect(page.getByTestId("add-donor-repair")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("qty-transfer")).toHaveText("2");
  const runId = ((await page.getByTestId("run-line").textContent()) ?? "").match(/run-\d{5}/)![0];
  await expect(page.getByTestId("scene")).toHaveAttribute("data-run", runId);
});

test("waiting cost at exactly break-even shows a tie", async ({ page }) => {
  await openLab(page);
  await expect(page.getByTestId("set-break-even")).toContainText("$16.25");
  await page.getByTestId("set-break-even").click();
  await expect(page.getByTestId("tie-note")).toContainText("Transfer and Expedite both score 240");
  await expect(page.getByTestId("recommendation")).toContainText("tie at a score of 240");
  await page.getByTestId("jobday-20").click();
  await expect(page.getByTestId("tie-note")).toHaveCount(0);
  await expect(page.getByTestId("recommendation")).toContainText("Expedit");
});

test("disabled controls say why", async ({ page }) => {
  await openLab(page, "&webgl=off");
  await expect(page.getByTestId("view-service")).toBeDisabled();
  await expect(page.getByTestId("view-service")).toHaveAttribute("title", /need WebGL/);
  await page.getByTestId("option-wait").click();
  await expect(page.getByTestId("inspect-jobs")).toBeDisabled();
  await expect(page.getByTestId("inspect-jobs")).toHaveAttribute("title", /readies no job sooner/);
});
