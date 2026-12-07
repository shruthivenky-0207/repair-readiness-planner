import { expect, test, type Page } from "@playwright/test";

// Policy Benchmark: a leadership scorecard over held-out scenarios, then one scenario, then one replay day.

const LEGACY = "/?view=lab&dataset=external&seed=50008&a=adaptive_rule&b=rolling_horizon&day=0";
const ready = (page: Page) => expect(page.getByTestId("benchmark-ready")).toBeVisible({ timeout: 20000 });

test("a benchmark link that still says view=lab opens the benchmark with its seed, pair, and day", async ({ page }) => {
  await page.goto(LEGACY);
  await ready(page);
  await expect(page.getByTestId("tab-forecast")).toHaveAttribute("aria-selected", "true");
  await expect(page).toHaveURL(/view=forecast/);
  await expect(page).toHaveURL(/sec=benchmark/);
  await expect(page.getByTestId("ev-benchmark")).toHaveAttribute("open", "");
  await expect(page.getByTestId("seed-select")).toHaveValue("50008");
  await expect(page.getByTestId("baseline-select")).toHaveValue("adaptive_rule");
  await expect(page.getByTestId("policy-b")).toHaveValue("rolling_horizon");
  await expect(page.getByTestId("scene")).toHaveAttribute("data-run", /:50008:adaptive_rule:rolling_horizon$/);
  await expect(page.getByTestId("day-label")).toHaveText(/^Day 0 of 59/);
});

test("seed 50008 reconciles $85 into the engine's own charges", async ({ page }) => {
  await page.goto(LEGACY);
  await ready(page);
  await expect(page.getByTestId("rec-total")).toContainText("$385.00");
  await expect(page.getByTestId("rec-total")).toContainText("$300.00");
  await expect(page.getByTestId("rec-total")).toContainText("$85.00 lower");
  await expect(page.getByTestId("rec-freight")).toContainText("$268.00");
  await expect(page.getByTestId("rec-freight")).toContainText("$240.00");
  await expect(page.getByTestId("rec-freight")).toContainText("Prairie Ridge orders $28, rest of network $240");
  await expect(page.getByTestId("rec-holding")).toContainText("468 kit-days");
  await expect(page.getByTestId("rec-holding")).toContainText("240 kit-days");
  await expect(page.getByTestId("reconcile-text")).toContainText("Rolling horizon costs $85.00 less than Adaptive + rule: $28.00 less freight and $57.00 less holding.");
  // the scenario has no Prairie Ridge jobs, so its service numbers are not defined
  await expect(page.getByTestId("rec-ontime-a")).toHaveText("No jobs due");
  await expect(page.getByTestId("reconcile-text")).toContainText("No Prairie Ridge jobs are requested");
  // first decision difference: Adaptive orders 4 on day 0, Rolling horizon waits
  await expect(page.getByTestId("difference-panel")).toContainText("First decision difference: day 0");
  await expect(page.getByTestId("diff-chosen").first()).toHaveText("replenish 4");
  await expect(page.getByTestId("diff-chosen").nth(1)).toHaveText("wait");
});

test("scorecard: lowest observed mean, paired against the baseline, with the uncertain runner-up comparison", async ({ page }) => {
  await page.goto("/?view=benchmark&dataset=external");
  await ready(page);
  await expect(page.getByTestId("bench-best")).toHaveText("Rolling horizon: $410.77 per 60-day scenario");
  await expect(page.getByTestId("verdict-baseline")).toContainText("$53.81 lower mean cost than Adaptive + rule on the same seeds (95% CI $43.05 to $64.57 lower)");
  await expect(page.getByTestId("verdict-baseline")).toContainText("Cheaper in 243 of 300 scenarios");
  await expect(page.getByTestId("verdict-runner")).toContainText("$20.12 lower observed mean cost than Q-learning");
  await expect(page.getByTestId("verdict-runner")).toContainText("95% CI $42.95 lower to $2.72 higher");
  await expect(page.getByTestId("verdict-runner")).toContainText("the advantage is uncertain");
  await expect(page.getByTestId("ontime-adaptive_rule")).toContainText("100.0%");
  await expect(page.getByTestId("ontime-jobs-adaptive_rule")).toHaveText("5,165 of 5,165 jobs");
  await expect(page.getByTestId("full-scorecard")).not.toHaveAttribute("open", "");
  await expect(page.getByTestId("ontime-rolling_horizon")).toContainText("98.1%");
  await expect(page.getByTestId("overdue-q_learning")).toContainText("2 of 300");
  await expect(page.getByTestId("outcomes-rolling_horizon")).toContainText("243 / 0 / 57");

  // switching the baseline re-orients every paired number
  await page.getByTestId("baseline-select").selectOption("q_learning");
  await expect(page.getByTestId("paired-rolling_horizon")).toContainText("$20.12 lower");
  await expect(page.getByTestId("paired-rolling_horizon")).toContainText("uncertain");
  await expect(page.getByTestId("outcomes-rolling_horizon")).toContainText("68 / 136 / 96");
  await expect(page.getByTestId("paired-adaptive_rule")).toContainText("$33.69 higher");
  await expect(page).toHaveURL(/a=q_learning/);
});

test("cost breakdown sums to the mean before rounding, for every policy", async ({ page }) => {
  await page.goto("/?view=benchmark");
  await ready(page);
  for (const p of ["fixed_minmax", "adaptive_rule", "rolling_horizon", "q_learning"]) {
    const mean = (await page.getByTestId(`mean-${p}`).locator("b").textContent())!;
    await expect(page.getByTestId(`part-sum-${p}`)).toHaveText(mean);
  }
});

test("meaningful-difference and costly-loss replays use the same baseline", async ({ page }) => {
  await page.goto("/?view=benchmark");
  await ready(page);
  await expect(page.getByTestId("seed-select")).toHaveValue("50116");
  await page.getByTestId("loss-case").click();
  await expect(page.getByTestId("seed-select")).toHaveValue("50196");
  await expect(page.getByTestId("scene")).toHaveAttribute("data-run", /:50196:adaptive_rule:rolling_horizon$/);
  await expect(page.getByTestId("reconcile-text")).toContainText("Rolling horizon costs $286.25 more than Adaptive + rule");
  await page.getByTestId("example-win").click();
  await expect(page.getByTestId("reconcile-text")).toContainText("Rolling horizon costs $358.00 less than Adaptive + rule");
});

test("a copied replay day reopens on that day, and the map toggles between policies", async ({ page }) => {
  await page.goto("/?view=benchmark&dataset=synthetic&seed=50196&a=adaptive_rule&b=rolling_horizon&day=12");
  await ready(page);
  await expect(page.getByTestId("day-label")).toHaveText(/^Day 12 of 59/);
  await expect(page.getByTestId("compare-numbers")).toContainText("Selected replay day: close of day 12");
  await expect(page.getByTestId("compare-numbers")).toContainText("Full run, day 0 through day 59");
  await page.getByTestId("show-a").click();
  await expect(page.getByTestId("show-a")).toHaveAttribute("aria-pressed", "true");
  await page.getByTestId("side-by-side").check();
  await expect(page.getByTestId("compare-stage")).toBeVisible();
  await page.getByTestId("step-forward").click();
  await expect(page).toHaveURL(/bday=13/);
});

test("timeline markers on the same day are one clickable button", async ({ page }) => {
  await page.goto("/?view=benchmark");
  await ready(page);
  const marks = page.getByTestId("tl-marker");
  const days = await marks.evaluateAll((els) => els.map((e) => `${e.closest(".tl-lane")?.textContent}|${e.getAttribute("data-day")}`));
  expect(new Set(days).size).toBe(days.length);
  await marks.nth(2).click();
  const d = await marks.nth(2).getAttribute("data-day");
  await expect(page.getByTestId("day-label")).toHaveText(new RegExp(`^Day ${d} of`));
});

test("data and methods: provenance, what is synthetic, and the opening-plus-operations formula", async ({ page }) => {
  await page.goto("/?view=benchmark&dataset=external");
  await ready(page);
  await expect(page.getByTestId("provenance")).toBeHidden();
  await page.getByTestId("data-methods").locator("summary").click();
  await expect(page.getByTestId("provenance")).toContainText("CC BY 4.0");
  await expect(page.getByTestId("provenance")).toContainText("10.5281/zenodo.4656022");
  await expect(page.getByTestId("data-methods")).toContainText("only the demand shape comes from data");
  await page.getByTestId("more-results").locator("summary").click();
  await expect(page.getByTestId("basis-formula")).toContainText("Opening inventory spend is not included");
  await page.getByTestId("basis-opening").click();
  await expect(page.getByTestId("basis-formula")).toContainText("ABC $17,988, CP-SAT $17,992");
  await expect(page.getByTestId("lifecycle-matrix").locator("tbody td")).toHaveCount(12);
});

test("dashboard charts: trade-off tooltip, sensitivity, disruption and cost-part dots", async ({ page }) => {
  await page.goto("/?view=benchmark");
  await ready(page);
  const charts = ["chart-tradeoff", "chart-sensitivity", "chart-conditions", "chart-components"];
  for (const id of charts) await expect(page.getByTestId(id)).toBeVisible();
  await page.getByTestId("pt-rolling_horizon").hover();
  await expect(page.getByTestId("chart-tradeoff").getByTestId("chart-tip")).toContainText("$555.20");
  await expect(page.getByTestId("chart-tradeoff").getByTestId("chart-tip")).toContainText("98.7%");
  await expect(page.getByTestId("chart-sensitivity")).toContainText("where Rolling horizon is lowest");
  await expect(page.getByTestId("chart-conditions").locator("[data-testid^=dot-]")).toHaveCount(16);
  await page.getByTestId("chart-components").getByTestId("dot-0-adaptive_rule").focus();
  await expect(page.getByTestId("chart-components").getByTestId("chart-tip")).toContainText("Freight");
});
