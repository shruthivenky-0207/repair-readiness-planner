import { expect, test } from "@playwright/test";

test("WebGL fallback works in replenishment and benchmark views", async ({ page }) => {
  await page.goto("/?view=replenishment&webgl=off");
  await expect(page.getByTestId("webgl-fallback")).toBeVisible();
  await expect(page.getByTestId("replen-decision")).toBeVisible();
  await page.goto("/?view=benchmark&webgl=off");
  // one map with a policy toggle; side by side draws one 2D map per policy
  await expect(page.getByTestId("webgl-fallback")).toHaveCount(1);
  await page.getByTestId("side-by-side").check();
  await expect(page.getByTestId("webgl-fallback")).toHaveCount(2);
  await expect(page.getByTestId("bench-table")).toBeVisible();
});
