import { expect, test, type Page } from "@playwright/test";

// The four connected views share one scenario, one run, one day, and one baseline.

const upToDate = (page: Page) => expect(page.getByTestId("sb-status")).toHaveText("Up to date");
const runId = async (page: Page) => ((await page.getByTestId("sb-run").textContent()) ?? "").match(/run-\d+/)![0];

test("the full path: Leadership decision, donor shelf in the twin, donor repair, downstream projections", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("tab-leadership")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("lead-headline")).toHaveText("One missing part is holding up five repairs.");
  await expect(page.getByTestId("lead-decision")).toContainText("Transfer 3 mounting kits from Cedar Hollow");
  await expect(page.getByTestId("m-ready")).toContainText("4 of 6");
  await page.getByTestId("select-recommended").click();
  await expect(page.getByTestId("sb-plan")).toContainText("Transfer");
  await upToDate(page);
  const first = await runId(page);

  // jump inside the donor facility, to its mounting kit shelf
  await page.getByTestId("tab-twin").click();
  const scene = page.getByTestId("twin-scene");
  await expect(scene).toHaveAttribute("data-run", first);
  await page.getByTestId("go-donor").click();
  await expect(scene).toHaveAttribute("data-site", "SC-CDH");
  await expect(scene).toHaveAttribute("data-selected", "shelf:kits");
  await expect(page.getByTestId("insp-transferable")).toContainText("3");

  // add a donor repair from the walkthrough
  await page.getByTestId("walk-4").click();
  await expect(page.getByTestId("ctl-donor")).toBeChecked();
  await upToDate(page);
  const second = await runId(page);
  expect(second).not.toBe(first);
  await expect(scene).toHaveAttribute("data-run", second);
  await expect(page.getByTestId("insp-transferable")).toContainText("2");
  await expect(page.getByTestId("sb-plan")).toContainText("Transfer");

  // the downstream trace names the change with the fixture's numbers
  await page.getByTestId("tab-forecast").click();
  await expect(page.getByTestId("fc-scope")).toContainText(second);
  const trace = page.getByTestId("fc-trace");
  await expect(trace).toContainText("donor repair added at Cedar Hollow");
  await expect(trace).toContainText("Kits free to transfer");
  await expect(trace).toContainText("3 to 2");
  await expect(trace).toContainText("3 kits, arriving day 1 to 2 kits, arriving day 1");
  await expect(trace).toContainText("4 to 3");
  await expect(page.getByTestId("fc-ship-cur-SIM-0001")).toContainText("2 mounting kits");
  await expect(page.getByTestId("fc-ship-base-SIM-0001")).toHaveCount(0);

  // every view shows the same completed run and the 2-kit transfer
  await page.getByTestId("tab-planner").click();
  expect(await runId(page)).toBe(second);
  await expect(page.getByTestId("queue-transfer")).toContainText("Move 2 mounting kits from Cedar Hollow");
  await expect(page.getByTestId("flow-split")).toContainText("2");
  await page.getByTestId("tab-leadership").click();
  expect(await runId(page)).toBe(second);
  await expect(page.getByTestId("plan-differs")).toBeVisible();
  await expect(page.getByTestId("m-ready")).toContainText("1 of 6");
  await page.getByTestId("daypick-1").click();
  await expect(page.getByTestId("m-ready")).toContainText("3 of 6");
});

test("a job selected in the Planner is the job the twin inspects and the Forecast marks", async ({ page }) => {
  await page.goto("/?view=planner");
  await upToDate(page);
  await page.getByTestId("dl-row-PRR-J5").getByRole("button", { name: /Inspect/ }).click();
  await expect(page.getByTestId("tab-twin")).toHaveAttribute("aria-selected", "true");
  const scene = page.getByTestId("twin-scene");
  await expect(scene).toHaveAttribute("data-site", "SC-PRR");
  await expect(scene).toHaveAttribute("data-selected", "bay:PRR-J5");
  await expect(page.getByTestId("insp-bay")).toContainText("PRR-J5");
  await page.getByTestId("tab-forecast").click();
  await expect(page.getByTestId("fc-job")).toHaveAttribute("data-job", "PRR-J5");
  await expect(page.getByTestId("fc-job")).toContainText("PRR-J5: ready day 7");
});

test("rapid edits show the last request only, and the old results stay labeled while it runs", async ({ page }) => {
  await page.goto("/?view=twin");
  await upToDate(page);
  const range = page.getByTestId("ctl-delay");
  await range.focus();
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowRight");
  await page.getByTestId("ctl-donor").click();
  await page.getByTestId("ctl-donor").click();
  await page.getByTestId("ctl-option-expedite").click();
  await upToDate(page);
  await expect(page.getByTestId("sb-scenario")).toContainText("8 days");
  await expect(page.getByTestId("sb-plan")).toContainText("Expedite");
  await expect(page.getByTestId("ctl-donor")).not.toBeChecked();
  await expect(page.getByTestId("twin-scene")).toHaveAttribute("data-run", await runId(page));
});

test("the scenario survives tab switches and a reload, and pinning sets the baseline", async ({ page }) => {
  await page.goto("/?view=twin");
  await upToDate(page);
  await page.getByTestId("ctl-donor").click();
  await upToDate(page);
  const id = await runId(page);
  for (const v of ["leadership", "planner", "forecast", "twin"]) {
    await page.getByTestId(`tab-${v}`).click();
    expect(await runId(page)).toBe(id);
  }
  await expect(page.getByTestId("ctl-donor")).toBeChecked();
  await page.reload();
  await upToDate(page);
  await expect(page.getByTestId("ctl-donor")).toBeChecked();
  await page.getByTestId("pin-baseline").click();
  await expect(page.getByTestId("sb-baseline")).toContainText("Pinned");
  await page.getByTestId("tab-leadership").click();
  await expect(page.getByTestId("m-sooner")).toContainText("0");
  await page.getByTestId("reset-baseline").click();
  await expect(page.getByTestId("sb-baseline")).toContainText("Opening scenario");
});

test("keyboard: readiness tiles open their explanation and the forecast cursor moves the shared day", async ({ page }) => {
  await page.goto("/");
  await upToDate(page);
  await page.getByTestId("tile-PRR-J5").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("job-explain")).toContainText("PRR-J5");
  await page.getByTestId("tab-forecast").click();
  const svg = page.getByTestId("fc-svg");
  await svg.focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await expect(page.getByTestId("fc-cursor")).toHaveAttribute("data-day", "3");
  await expect(page.getByTestId("sb-day")).toContainText("3 of 9");
});

test("reduced motion steps the twin playhead by whole days", async ({ page }) => {
  await page.goto("/?view=twin");
  await page.getByTestId("reduced-motion").check();
  await upToDate(page);
  await page.getByTestId("play-toggle").click();
  await expect(page.getByTestId("day-label")).toHaveText(/^Day [3-9] of/, { timeout: 8000 });
  expect(Number.isInteger(Number(await page.getByTestId("scrubber").inputValue()))).toBe(true);
});

test("without WebGL the twin draws the same objects in 2D and they stay selectable", async ({ page }) => {
  await page.goto("/?view=twin&webgl=off");
  await expect(page.getByTestId("twin-fallback")).toBeVisible();
  await page.getByTestId("twin-2d").getByRole("button", { name: "Cedar Hollow" }).click();
  await expect(page.getByTestId("insp-site")).toContainText("Cedar Hollow");
  await page.getByTestId("go-donor").click();
  await page.getByTestId("twin-2d").getByRole("button", { name: /Mounting kit bin/ }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("insp-shelf")).toBeVisible();
});

test("small screens keep every view inside the viewport", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const v of ["leadership", "planner", "twin", "forecast"]) {
    await page.goto(`/?view=${v}`);
    await upToDate(page);
    const [sw, cw] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
    expect(sw, v).toBeLessThanOrEqual(cw);
  }
});

test("older links open the matching view or evidence section", async ({ page }) => {
  await page.goto("/?view=lab");
  await expect(page.getByTestId("tab-twin")).toHaveAttribute("aria-selected", "true");
  await page.goto("/?view=opening");
  await expect(page.getByTestId("tab-forecast")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("ev-opening")).toHaveAttribute("open", "");
  await page.goto("/?view=replenishment");
  await expect(page.getByTestId("ev-replenishment")).toHaveAttribute("open", "");
});

test("Leadership leads with part availability and SLA KPIs and their charts", async ({ page }) => {
  await page.goto("/?day=1");
  await upToDate(page);
  await expect(page.getByTestId("kpi-availability")).toContainText("Part availability");
  await expect(page.getByTestId("kpi-availability")).toContainText("80%");
  await expect(page.getByTestId("kpi-sla")).toContainText("67%");
  await expect(page.getByTestId("kpi-sla-count")).toHaveText("4 of 6 repairs have parts by their need date");
  await expect(page.getByTestId("kpi-sla")).toContainText("Below the 95% target");
  await expect(page.getByTestId("status-donut-ready")).toContainText("4");
  await expect(page.getByTestId("status-donut-arriving")).toContainText("2");
  await expect(page.getByTestId("kpi-sla-options")).toContainText("17%");
  await expect(page.getByTestId("kpi-sla-options")).toContainText("100%");
  await expect(page.getByTestId("kpi-cost-options")).toContainText("$225");
  await expect(page.getByTestId("kpi-network")).toContainText("Repair SLA by replenishment policy");
  // switching the plan to Wait moves the SLA gauge
  await page.getByTestId("tab-twin").click();
  await page.getByTestId("ctl-option-wait").click();
  await page.getByTestId("tab-leadership").click();
  await expect(page.getByTestId("kpi-sla")).toContainText("17%");
});
