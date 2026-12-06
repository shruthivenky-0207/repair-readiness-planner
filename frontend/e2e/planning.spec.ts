import { expect, test } from "@playwright/test";

test("opening stock compares the ABC rule with CP-SAT on the same constraints", async ({ page }) => {
  await page.goto("/?view=opening");
  await expect(page.getByTestId("opening-ready")).toBeVisible();
  const pctOf = async (id: string) => parseFloat((await page.getByTestId(id).textContent()) ?? "0");
  expect(await pctOf("cov-cpsat")).toBeGreaterThan(await pctOf("cov-abc"));
  await expect(page.getByTestId("cov-diff")).toContainText("pp");
  await expect(page.getByTestId("opening-status")).toContainText("coverage");
  // the mounting kit is selected first: placement by site and the jobs it unlocks
  await expect(page.getByTestId("pick-detail")).toContainText("Trinity DC pool");
  await expect(page.getByTestId("kit-jobs")).toContainText("Prairie Ridge");
  // the historical single-center result is labeled separately
  await expect(page.getByTestId("historical")).toContainText("94.1%");
  await expect(page.getByTestId("historical")).toContainText("67.1%");
  // another budget swaps to its precomputed result
  const before = await page.getByTestId("spend-cpsat").textContent();
  await page.getByTestId("opening-budget").selectOption("12000");
  await expect(page.getByTestId("spend-cpsat")).not.toHaveText(before ?? "");
  await page.getByTestId("site-DC-TRN").click();
  await expect(page.getByTestId("batching")).toContainText("unmet");
});

test("replenishment explains the order and reruns with a longer lead time", async ({ page }) => {
  await page.goto("/?view=replenishment");
  await expect(page.getByTestId("replenishment-ready")).toBeVisible();
  await expect(page.getByTestId("replen-decision")).toContainText("Fixed min/max");
  await expect(page.getByTestId("replen-decision")).toContainText("Adaptive min/max");
  await expect(page.getByTestId("replen-reason")).toContainText(/Position \d+/);
  await expect(page.getByTestId("replen-results")).toContainText("Job-days waiting");
  await page.getByTestId("replen-lead").fill("7");
  await page.getByTestId("replen-run").click();
  await expect(page.getByText("lead 7 days (quoted 3)")).toBeVisible();
});
