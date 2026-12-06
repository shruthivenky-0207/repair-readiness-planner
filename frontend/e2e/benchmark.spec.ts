import { expect, test } from "@playwright/test";

test("policy benchmark loads saved results without retraining", async ({ page }) => {
  await page.goto("/?view=benchmark");
  await expect(page.getByTestId("bench-meta")).toContainText("held-out scenarios");
  await expect(page.getByTestId("bench-table")).toBeVisible();
  await expect(page.getByTestId("paired-table")).toContainText("Q-learning vs Adaptive + rule");
  await expect(page.getByTestId("condition-table")).toContainText("route delay");
});

test("synchronized replay jumps to the decision that split the outcomes", async ({ page }) => {
  await page.goto("/?view=benchmark");
  await expect(page.getByTestId("seed-select")).toHaveValue("50120");
  await expect(page.getByTestId("compare-stage")).toHaveAttribute("data-run", /:50120:adaptive_rule:q_learning$/);

  // first difference: both sides show what they saw, their options, and their choice
  await page.getByTestId("jump-difference").click();
  await expect(page.getByTestId("day-label")).toHaveText(/^Day 0 of/);
  await expect(page.getByTestId("difference-panel")).toContainText("What it could see");
  await expect(page.getByTestId("diff-chosen").first()).toHaveText("replenish 4");
  await expect(page.getByTestId("diff-chosen").nth(1)).toHaveText("wait");

  // the route delay on day 25: the rule orders, Q-learning waits, and waiting diverges
  await page.getByTestId("jump-decisive").click();
  await expect(page.getByTestId("day-label")).toHaveText(/^Day 25 of/);
  await expect(page.getByTestId("diff-chosen").first()).toHaveText("replenish 19");
  await expect(page.getByTestId("diff-chosen").nth(1)).toHaveText("wait");
  await expect(page.getByTestId("diff-jobdays").first()).toHaveText("0");
  await expect(page.getByTestId("diff-jobdays").nth(1)).toHaveText("25");
  await expect(page.getByTestId("difference-panel")).toContainText("Q -");

  // stepping keeps both sides on the same day
  await page.getByTestId("step-forward").click();
  await expect(page.getByTestId("day-label")).toHaveText(/^Day 26 of/);
  await expect(page.getByTestId("compare-numbers")).toContainText("On day 26");
  await expect(page.getByTestId("compare-numbers")).toContainText("Full run");
});
