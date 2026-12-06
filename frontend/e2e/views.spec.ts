import { expect, test } from "@playwright/test";

test("scene and comparison come from the same run", async ({ page }) => {
  await page.goto("/?view=lab");
  await expect(page.getByTestId("qty-transfer")).toHaveText("3");
  await expect(page.getByTestId("run-line")).toHaveAttribute("data-loading", "false");
  const line = (await page.getByTestId("run-line").textContent()) ?? "";
  const runId = line.match(/run-\d{5}/)![0];
  await expect(page.getByTestId("scene")).toHaveAttribute("data-run", runId);
  await page.getByTestId("add-donor-repair").click();
  await expect(page.getByTestId("donor-change")).toBeVisible();
  await expect(page.getByTestId("run-line")).toHaveAttribute("data-loading", "false");
  const line2 = (await page.getByTestId("run-line").textContent()) ?? "";
  const runId2 = line2.match(/run-\d{5}/)![0];
  expect(runId2).not.toBe(runId);
  await expect(page.getByTestId("scene")).toHaveAttribute("data-run", runId2);
  // the delayed shipment label in the scene matches the backend ETA
  await expect(page.getByTestId("ship-SH-1001")).toContainText("arrives day 7");
  await expect(page.getByTestId("ship-SH-1001")).toContainText("late");
});

test("facility click opens detail tied to the run", async ({ page }) => {
  await page.goto("/?view=lab&webgl=off");
  await page.getByTestId("load-interview").click();
  await expect(page.getByTestId("qty-transfer")).toHaveText("3");
  await page.getByTestId("webgl-fallback").getByText("Cedar Hollow", { exact: true }).click();
  await expect(page.getByTestId("facility-card")).toContainText("KIT-DR");
  await expect(page.getByTestId("facility-card")).toContainText("Close of day 0");
});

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

test("reduced motion replays whole days", async ({ page }) => {
  await page.goto("/?view=lab");
  await page.getByTestId("reduced-motion").check();
  await page.getByTestId("load-interview").click();
  await expect(page.getByTestId("qty-transfer")).toHaveText("3");
  await page.getByTestId("play-toggle").click();
  await expect(page.getByTestId("day-label")).toHaveText(/^Day 2 of/, { timeout: 5000 });
  const value = Number(await page.getByTestId("scrubber").inputValue());
  expect(Number.isInteger(value)).toBe(true);
});
