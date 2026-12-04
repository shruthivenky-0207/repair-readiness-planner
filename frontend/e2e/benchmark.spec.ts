import { expect, test } from "@playwright/test";

test("policy benchmark loads saved results and replays a held-out seed", async ({ page }) => {
  await page.goto("/?view=benchmark");
  await expect(page.getByTestId("bench-meta")).toContainText("held-out scenarios");
  await expect(page.getByTestId("bench-table")).toBeVisible();
  await expect(page.getByTestId("paired-table")).toContainText("Q-learning vs Adaptive + rule");
  await expect(page.getByTestId("condition-table")).toContainText("route delay");
  // the decision trace shows the Q state, feasible actions, and the chosen action
  await page.getByTestId("replay-q_learning").click();
  await page.getByTestId("scrubber").fill("10");
  await expect(page.getByTestId("decision-trace")).toContainText("Q state");
  await expect(page.getByTestId("action-menu")).toContainText("Q value");
  await page.getByTestId("replay-adaptive_rule").click();
  await expect(page.getByTestId("decision-trace")).toContainText("Adaptive + rule on this seed");
});
