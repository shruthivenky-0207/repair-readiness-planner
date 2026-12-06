import { expect, test } from "@playwright/test";

// The interview walkthrough, driven through the real UI against the real API.
test("interview scenario: delay, compare, add donor repair", async ({ page }) => {
  await page.goto("/?view=lab");
  await page.getByTestId("load-interview").click();

  // opening state: six actuators, one kit, one job parts-ready
  await expect(page.getByTestId("ready-count")).toContainText("1 of 6 jobs parts-ready");
  await expect(page.getByTestId("run-line")).toContainText(/run-\d{5}/);

  // option comparison derived by the backend
  await expect(page.getByTestId("qty-transfer")).toHaveText("3");
  await expect(page.getByTestId("qty-expedite")).toHaveText("5");
  await expect(page.getByTestId("earlier-transfer")).toHaveText("3");
  await expect(page.getByTestId("earlier-expedite")).toHaveText("5");
  await expect(page.getByTestId("freight-transfer")).toHaveText("$45");
  await expect(page.getByTestId("freight-expedite")).toHaveText("$240");
  await expect(page.getByTestId("pairwise")).toContainText("$195");
  await expect(page.getByTestId("donor-feasible")).toContainText("3 kits");
  await expect(page.getByTestId("recommendation")).toContainText("Transfer");

  // replay the transfer: by day 1 four jobs are parts-ready
  await page.getByTestId("option-transfer").click();
  await page.getByTestId("scrubber").fill("1");
  await expect(page.getByTestId("ready-count")).toContainText("4 of 6");
  await page.getByTestId("option-expedite").click();
  await expect(page.getByTestId("ready-count")).toContainText("6 of 6");

  // add a donor repair: transferable quantity drops from three to two
  const firstRun = await page.getByTestId("run-line").textContent();
  await page.getByTestId("add-donor-repair").click();
  await expect(page.getByTestId("donor-change")).toContainText("fell from 3 to 2");
  await expect(page.getByTestId("donor-pill")).toContainText("3 2 kits");
  await expect(page.getByTestId("run-line")).not.toHaveText(firstRun ?? "");
  await expect(page.getByTestId("qty-transfer")).toHaveText("2");
  await expect(page.getByTestId("earlier-transfer")).toHaveText("2");
  await expect(page.getByTestId("recommendation")).toContainText("Expedite");

  // explanation grounded in the active run
  await page.getByTestId("explain-why_transfer_qty").click();
  await expect(page.getByTestId("explain-answer")).toContainText("6 unreserved on hand - 3 committed");
  await expect(page.getByTestId("explain-answer")).toContainText("from 3 to 2");
});

test("keyboard controls drive the walkthrough", async ({ page }) => {
  await page.goto("/?view=lab");
  await page.locator("body").press("l");
  await expect(page.getByTestId("qty-transfer")).toHaveText("3");
  await page.locator("body").press("3");
  await expect(page.getByTestId("option-expedite")).toHaveAttribute("aria-pressed", "true");
  await page.locator("body").press("d");
  await expect(page.getByTestId("qty-transfer")).toHaveText("2");
});

test("WebGL fallback renders the same run as a 2D map", async ({ page }) => {
  await page.goto("/?view=lab&webgl=off");
  await page.getByTestId("load-interview").click();
  await expect(page.getByTestId("webgl-fallback")).toBeVisible();
  await expect(page.getByTestId("fallback-badge")).toBeVisible();
  await expect(page.getByTestId("qty-transfer")).toHaveText("3");
});

test("walk-in spike: expedite sends only kits that complete a job", async ({ page }) => {
  await page.goto("/?view=lab");
  await page.getByTestId("load-interview").click();
  await expect(page.getByTestId("qty-expedite")).toHaveText("5");
  await page.getByTestId("spike-select").selectOption("2");
  await expect(page.getByTestId("run-line")).toBeVisible();
  // two walk-ins arrive with no actuators left, so expedite still sends five kits
  await expect(page.getByTestId("qty-expedite")).toHaveText("5");
  await expect(page.getByTestId("earlier-expedite")).toHaveText("5");
  await expect(page.getByText("PRR-X1")).toBeVisible();
});

test("side-by-side replay of transfer and expedite on one playhead", async ({ page }) => {
  await page.goto("/?view=lab");
  await expect(page.getByTestId("qty-transfer")).toHaveText("3");
  await page.getByTestId("mode-compare").click();
  await expect(page.getByTestId("pane-a")).toContainText("Transfer");
  await expect(page.getByTestId("pane-b")).toContainText("Expedite");
  await page.getByTestId("jump-difference").click();
  await expect(page.getByTestId("diff-chosen").first()).toHaveText("transfer 3");
  await expect(page.getByTestId("diff-chosen").nth(1)).toHaveText("expedite 5");
  await page.getByTestId("step-forward").click();
  await expect(page.getByTestId("compare-numbers")).toContainText("On day 1");
  // full-run modeled cost carries the score arithmetic for each side
  await expect(page.getByTestId("full-run-cost")).toContainText("45 + 15 x 12 = 225");
  await expect(page.getByTestId("full-run-cost")).toContainText("240 + 15 x 0 = 240");
  // add the donor repair without leaving compare mode
  await page.getByTestId("add-donor-repair").click();
  await expect(page.getByTestId("donor-feasible")).toContainText("2 kits");
  await expect(page.getByTestId("full-run-cost")).toContainText("45 + 15 x 18 = 315");
  await expect(page.getByTestId("recommendation-change")).toContainText("from Transfer to Expedite");
});

test("explain why the recommendation changed after the donor edit", async ({ page }) => {
  await page.goto("/?view=lab");
  await expect(page.getByTestId("qty-transfer")).toHaveText("3");
  await page.getByTestId("add-donor-repair").click();
  await expect(page.getByTestId("qty-transfer")).toHaveText("2");
  await page.getByTestId("explain-why_changed").click();
  await expect(page.getByTestId("explain-answer")).toContainText("45 + 15 x 12 = 225");
  await expect(page.getByTestId("explain-answer")).toContainText("45 + 15 x 18 = 315");
  await expect(page.getByTestId("explain-answer")).toContainText("from $16.25 to $10.83");
});

test("2D fallback supports compare with a side switch and both bay rows", async ({ page }) => {
  await page.goto("/?view=lab&webgl=off");
  await expect(page.getByTestId("qty-transfer")).toHaveText("3");
  await page.locator("body").press("c");
  // one map, a side switch, and both options' bays on the board
  await expect(page.getByTestId("webgl-fallback")).toHaveCount(1);
  await expect(page.getByTestId("bay-row-transfer")).toBeVisible();
  await expect(page.getByTestId("bay-row-expedite")).toBeVisible();
  await page.getByTestId("pane-b").click();
  await expect(page.getByTestId("scene-caption")).toContainText("Expedite");
  await page.locator("body").press("j");
  await expect(page.getByTestId("difference-panel")).toBeVisible();
});
