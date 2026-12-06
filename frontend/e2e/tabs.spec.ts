import { expect, test } from "@playwright/test";

test("benchmark leads with the lowest observed mean on both datasets and explains the leakage", async ({ page }) => {
  await page.goto("/?view=benchmark");
  await expect(page.getByTestId("bench-best")).toHaveText("Rolling horizon: $555.20 per 60-day scenario");
  await expect(page.getByTestId("bench-headline")).toContainText("On the External Benchmark the lowest observed mean is Rolling horizon as well");
  await page.getByTestId("data-methods").locator("summary").click();
  await expect(page.getByTestId("leakage")).toContainText("$551.62");
  await expect(page.getByTestId("leakage")).toContainText("$600.26");
});

test("replenishment chart scrub sets the day for the readout and the scene", async ({ page }) => {
  await page.goto("/?view=replenishment");
  await expect(page.getByTestId("replen-readout")).toBeVisible();
  await page.getByTestId("play-toggle").click();
  const chart = page.getByRole("slider", { name: /Day shown in the chart/ });
  await chart.focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByTestId("play-toggle")).toHaveAttribute("aria-label", "Play replay");
  const day = Number((await chart.getAttribute("aria-valuenow")) ?? "-1");
  await expect(page.getByTestId("day-label")).toHaveText(new RegExp(`^Day ${day} of`));
  await expect(page.getByTestId("replen-readout")).toContainText(`Day ${day}`);
});

test("opening placement shows spend, cap, and what moved after a lead-time change", async ({ page }) => {
  await page.goto("/?view=opening");
  await expect(page.getByTestId("opening-summary")).toContainText("of $18,000 cap");
  await expect(page.getByTestId("place-cpsat-DC-TRN")).toContainText("5");
  await expect(page.getByTestId("place-abc-SC-PRR")).toContainText("7");
  const lead = page.getByTestId("opening-lead");
  const other = await lead.locator("option").evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value).find((v) => v !== "3"));
  await lead.selectOption(other!);
  await expect(page.getByTestId("placement-strip")).toBeVisible();
  // the previous placement is shown next to any cell that moved
  const moved = await page.getByTestId("placement-change").count();
  const cps = await page.getByTestId("place-cpsat-DC-TRN").textContent();
  expect(moved > 0 || cps?.includes("5")).toBeTruthy();
});
