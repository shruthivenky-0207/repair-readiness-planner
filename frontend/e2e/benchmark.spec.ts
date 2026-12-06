import { expect, test } from "@playwright/test";

test("policy benchmark loads saved results without retraining", async ({ page }) => {
  await page.goto("/?view=benchmark");
  await expect(page.getByTestId("bench-meta")).toContainText("held-out scenarios");
  await expect(page.getByTestId("bench-table")).toBeVisible();
  await expect(page.getByTestId("paired-table")).toContainText("Rolling horizon vs Adaptive + rule");
  await expect(page.getByTestId("condition-table")).toContainText("route delay");
  await expect(page.getByTestId("recommendation")).toContainText("Rolling horizon");
  await expect(page.getByTestId("sensitivity-table")).toBeVisible();
  await expect(page.getByTestId("latency-table")).toBeVisible();
});

test("benchmark switches datasets, shows provenance, the lifecycle matrix, and the loss case", async ({ page }) => {
  await page.goto("/?view=benchmark");
  await expect(page.getByTestId("benchmark-ready")).toBeVisible();
  await page.getByTestId("bench-tab-lifecycle").click();
  await expect(page.getByTestId("lifecycle-matrix")).toContainText("ABC rule");
  await expect(page.getByTestId("lifecycle-matrix").locator("tbody td")).toHaveCount(16);
  await page.getByTestId("dataset-external").click();
  await expect(page.getByTestId("bench-meta")).toContainText("External Benchmark");
  await page.getByTestId("bench-tab-data").click();
  await expect(page.getByTestId("provenance")).toContainText("CC BY 4.0");
  await expect(page.getByTestId("provenance")).toContainText("10.5281/zenodo.4656022");
  await page.getByTestId("loss-case").click();
  await expect(page.getByTestId("compare-stage")).toHaveAttribute("data-run", /:q_learning:rolling_horizon$/);
  await expect(page.getByTestId("scenario-line")).toContainText("car parts series");
});

test("synchronized replay jumps to the decision that split the outcomes", async ({ page }) => {
  await page.goto("/?view=benchmark");
  await expect(page.getByTestId("seed-select")).toHaveValue("50119");
  await expect(page.getByTestId("compare-stage")).toHaveAttribute("data-run", /:50119:adaptive_rule:q_learning$/);

  // first difference: both sides show what they saw, their options, and their choice
  await page.getByTestId("jump-difference").click();
  await expect(page.getByTestId("day-label")).toHaveText(/^Day 0 of/);
  await expect(page.getByTestId("difference-panel")).toContainText("What it could see");
  await expect(page.getByTestId("diff-chosen").first()).toHaveText("replenish 5");
  await expect(page.getByTestId("diff-chosen").nth(1)).toHaveText("wait");

  // day 12: the rule orders with one job owed, Q-learning waits for the inbound shipment, and waiting diverges
  await page.getByTestId("jump-decisive").click();
  await expect(page.getByTestId("day-label")).toHaveText(/^Day 12 of/);
  await expect(page.getByTestId("diff-chosen").first()).toHaveText("replenish 5");
  await expect(page.getByTestId("diff-chosen").nth(1)).toHaveText("wait");
  await expect(page.getByTestId("diff-jobdays").first()).toHaveText("0");
  await expect(page.getByTestId("diff-jobdays").nth(1)).toHaveText("1");
  await expect(page.getByTestId("difference-panel")).toContainText("Q -");

  // stepping keeps both sides on the same day
  await page.getByTestId("step-forward").click();
  await expect(page.getByTestId("day-label")).toHaveText(/^Day 13 of/);
  await expect(page.getByTestId("compare-numbers")).toContainText("On day 13");
  await expect(page.getByTestId("compare-numbers")).toContainText("Full run");
});
