import { expect, test } from "@playwright/test";

test("opening stock compares CP-SAT with the part-by-part baseline", async ({ page }) => {
  await page.goto("/?view=opening");
  await expect(page.getByTestId("opening-table")).toBeVisible();
  const cp = parseFloat((await page.getByTestId("cov-cpsat").textContent()) ?? "0");
  const base = parseFloat((await page.getByTestId("cov-baseline").textContent()) ?? "0");
  expect(cp).toBeGreaterThan(base);
  // the slow, expensive contactor is pooled at the DC and selecting its repair flags the missing part
  await expect(page.getByTestId("pooling")).toContainText("pool at DC");
  await page.getByTestId("rt-RT-HV").click();
  await expect(page.getByTestId("missing-components")).toContainText("HV-CONT");
  // lowering the budget reruns the optimizer with a new run id
  const before = await page.getByTestId("spend-cpsat").textContent();
  await page.getByTestId("budget-slider").fill("6000");
  await page.getByTestId("optimize").click();
  await expect(page.getByTestId("spend-cpsat")).not.toHaveText(before ?? "");
  await expect(page.getByTestId("batching")).toContainText("unmet");
});

test("replenishment explains the order and reruns with a longer lead time", async ({ page }) => {
  await page.goto("/?view=replenishment");
  await expect(page.getByTestId("replen-decision")).toBeVisible();
  await expect(page.getByTestId("replen-reason")).toContainText(/Position \d+/);
  await page.getByTestId("replen-lead").fill("7");
  await page.getByTestId("replen-run").click();
  await expect(page.getByText("lead 7 days, seed")).toBeVisible();
});
