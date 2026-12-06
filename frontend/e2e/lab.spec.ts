import { expect, test, type Page } from "@playwright/test";

// Disruption Lab: the first screen is the decision. Every number here comes from the live run of the fixture.

async function openLab(page: Page, query = "") {
  await page.goto(`/?view=lab${query}`);
  await expect(page.getByTestId("qty-transfer")).toHaveText(/\d/);
  await expect(page.getByTestId("run-line")).toHaveAttribute("data-loading", "false");
}

test("first screen: what happened, what is blocked, what to do, and what it costs", async ({ page }) => {
  await openLab(page);
  await expect(page.getByTestId("status-late")).toContainText("SH-1001 is 5 days late");
  await expect(page.getByTestId("status-missing")).toContainText("5 of 6 jobs missing parts");
  await expect(page.getByTestId("status-deadline")).toContainText("for kits by day 1");

  await expect(page.getByTestId("rec-headline")).toHaveText("Transfer 3 kits from Cedar Hollow.");
  await expect(page.getByTestId("rec-today")).toHaveText("Prairie Ridge has 1 of 6 jobs parts-ready today.");
  await expect(page.getByTestId("rec-effect")).toContainText("The transfer gets 4 of 6 parts-ready by day 1; PRR-J5 and PRR-J6 wait until day 7.");
  await expect(page.getByTestId("rec-donor")).toContainText("Cedar Hollow: 6 unreserved, 2 committed in the window, 1 protected, so 3 kits transferable.");

  const row = async (id: string, values: string[]) => {
    for (const [i, o] of ["wait", "transfer", "expedite"].entries()) await expect(page.getByTestId(`${id}-${o}`)).toHaveText(values[i]);
  };
  await row("ready-by", ["1 of 6", "4 of 6", "6 of 6"]);
  await row("missing", ["5", "2", "0"]);
  await row("jobdays", ["30", "12", "0"]);
  await row("freight", ["$0", "$45", "$240"]);
  await row("penalty", ["$450", "$180", "$0"]);
  await row("score", ["$450", "$225", "$240"]);
  await row("donor-days", ["0", "0", "0"]);

  await expect(page.getByTestId("pairwise")).toContainText("Expedite spends $195 more freight than transfer, readies 2 more jobs by day 1, and avoids 12 more waiting job-days.");
  await expect(page.getByTestId("pairwise")).toContainText("it costs $15 more in the model ($240 vs $225); the two tie at $16.25 per job-day.");
  await expect(page.getByTestId("jobs-summary")).toContainText("Transfer gets parts to PRR-J2, PRR-J3 and PRR-J4 earlier than waiting.");
  await expect(page.getByTestId("jobs-summary")).toContainText("PRR-J5 and PRR-J6 wait until day 7");
  // need date day 1, parts-ready day 7 under wait and transfer: six days late, which is its six waiting job-days
  await expect(page.getByTestId("job-row-PRR-J5")).toHaveText("PRR-J5day 1day 7 (6d late)day 7 (6d late)day 1");

  // no run hashes or key hints in the decision area; the run identity lives in Data and methods
  await expect(page.locator(".ld-decision kbd, .lab-controls kbd")).toHaveCount(0);
  await expect(page.getByTestId("run-line")).toBeHidden();
  await page.getByTestId("data-methods").locator("summary").click();
  await expect(page.getByTestId("run-line")).toContainText(/run-\d{5}/);
});

test("Add donor repair: 3 drops to 2 and the recommendation changes, with the reason", async ({ page }) => {
  await openLab(page);
  await page.getByTestId("add-donor-repair").click();
  await expect(page.getByTestId("donor-feasible")).toContainText("2 kits");
  await expect(page.getByTestId("qty-transfer")).toHaveText("2");
  await expect(page.getByTestId("rec-headline")).toHaveText("Expedite 5 kits from Trinity DC.");
  await expect(page.getByTestId("donor-change")).toContainText("transferable kits fall from 3 to 2");
  await expect(page.getByTestId("recommendation-change")).toContainText(
    "transfer readies 3 of 6 jobs by day 1 and costs $315 instead of $225, so expedite ($240) now has the lowest modeled decision cost");
  await expect(page.getByTestId("set-break-even")).toContainText("$10.83");
  // one control per action: the button is beside the breakdown and toggles back
  await expect(page.getByTestId("add-donor-repair")).toHaveCount(1);
  await page.getByTestId("add-donor-repair").click();
  await expect(page.getByTestId("donor-feasible")).toHaveText("3 kits");
  await expect(page.getByTestId("rec-headline")).toHaveText("Transfer 3 kits from Cedar Hollow.");
});

test("an exact tie at the break-even goes to the lower-freight option and says so", async ({ page }) => {
  await openLab(page);
  await page.getByTestId("set-break-even").click();
  await expect(page.getByTestId("tie-note")).toContainText("Transfer and Expedite both have a modeled decision cost of $240.00");
  await expect(page.getByTestId("recommendation")).toContainText("Transfer and Expedite tie at a modeled decision cost of $240");
  await expect(page.getByTestId("rec-headline")).toHaveText("Transfer 3 kits from Cedar Hollow.");
  await expect(page.getByTestId("break-even-note")).toContainText("at exactly that cost they tie");
  await page.getByTestId("jobday-20").click();
  await expect(page.getByTestId("tie-note")).toHaveCount(0);
  await expect(page.getByTestId("rec-headline")).toHaveText("Expedite 5 kits from Trinity DC.");
});

test("no delay: wait and transfer tie, and the break-even note does not claim that tie", async ({ page }) => {
  await openLab(page, "&delay=0");
  await expect(page.getByTestId("rec-headline")).toHaveText("Wait for SH-1001.");
  await expect(page.getByTestId("tie-note")).toContainText("Wait and Transfer both have a modeled decision cost of $75.00");
  await expect(page.getByTestId("break-even-note")).not.toContainText("they tie");
  await expect(page.getByTestId("jobdays-wait")).toHaveText("5");
});

test("scrubbing changes the selected-day snapshot, not the decision comparison", async ({ page }) => {
  await openLab(page, "&option=transfer");
  await expect(page.getByTestId("ready-count")).toContainText("1 of 6");
  await page.getByTestId("scrubber").fill("1");
  await expect(page.getByTestId("ready-count")).toContainText("4 of 6");
  // PRR-J5 and PRR-J6 are due day 1 and still missing at the close of day 1: overdue with zero waiting days so far
  await expect(page.getByTestId("snap-overdue")).toHaveText("2");
  await expect(page.getByTestId("snap-jobdays")).toHaveText("0");
  await page.getByTestId("scrubber").fill("5");
  await expect(page.getByTestId("snap-jobdays")).toHaveText("8");
  await expect(page.getByTestId("ready-by-transfer")).toHaveText("4 of 6");
  await page.getByTestId("scrubber").fill("7");
  await expect(page.getByTestId("ready-count")).toContainText("6 of 6");
  await expect(page.getByTestId("snap-overdue")).toHaveText("0");
  await expect(page.getByTestId("ready-by-transfer")).toHaveText("4 of 6");
});

test("labeled milestones for dispatch, arrival, and parts-ready jump the replay", async ({ page }) => {
  await openLab(page, "&option=transfer");
  const ms = page.getByTestId("milestones");
  await expect(ms).toContainText("Day 0 Dispatch: 3 kits leave Cedar Hollow");
  await expect(ms).toContainText("Day 1 Arrival: 3 kits reach Prairie Ridge");
  await expect(ms).toContainText("Day 1 Parts-ready: PRR-J2, PRR-J3, PRR-J4");
  await expect(ms).toContainText("Day 7 Arrival: 5 kits reach Prairie Ridge (SH-1001)");
  await page.getByTestId("milestone").filter({ hasText: "Day 7 Parts-ready" }).click();
  await expect(page.getByTestId("day-label")).toHaveText(/^Day 7 of 9/);
  await expect(page.getByTestId("route-line")).toContainText("Transfer: 3 kits, Cedar Hollow to Prairie Ridge, dispatched day 0, arriving day 1.");
  // the detailed event log is still there
  await page.getByTestId("event-log").locator("summary").click();
  await expect(page.getByTestId("event-log")).toContainText("Received 3 x KIT-DR");
});

test("share link: a copied Lab address restores inputs, option, and day", async ({ page }) => {
  await openLab(page, "&delay=5&donor=1&cost=20&walkins=0&option=wait&day=3");
  await expect(page.getByTestId("add-donor-repair")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("jobday-input")).toHaveValue("20");
  await expect(page.getByTestId("option-wait")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("day-label")).toHaveText(/^Day 3 of/);
  await page.getByTestId("option-expedite").click();
  await page.getByTestId("step-forward").click();
  await expect(page).toHaveURL(/option=expedite/);
  await expect(page).toHaveURL(/day=4/);
  await page.goto(page.url());
  await expect(page.getByTestId("option-expedite")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("day-label")).toHaveText(/^Day 4 of/);
  await expect(page.getByTestId("donor-feasible")).toContainText("2 kits");
});

test("select a bay and trace its kit", async ({ page }) => {
  await openLab(page, "&option=transfer");
  await expect(page.getByTestId("bay-PRR-J3")).toHaveAttribute("data-status", "waiting");
  await page.getByTestId("bay-PRR-J3").click();
  await expect(page.getByTestId("job-trace")).toContainText("PRR-J3: kit missing on day 0");
  await expect(page.getByTestId("trace-wait")).toContainText("due day 2, now day 7");
  await expect(page.getByTestId("trace-transfer")).toContainText("3 kits from Cedar Hollow");
  await page.getByTestId("trace-kit").click();
  await expect(page.getByTestId("scene")).toHaveAttribute("data-view", "network");
});

test("bays change only on the recorded reservation day", async ({ page }) => {
  await openLab(page, "&option=transfer");
  await expect(page.getByTestId("bay-PRR-J2")).toHaveAttribute("data-status", "waiting");
  await page.getByTestId("scrubber").fill("0.95");
  await expect(page.getByTestId("bay-PRR-J2")).toHaveAttribute("data-status", "waiting");
  await page.getByTestId("scrubber").fill("1");
  await expect(page.getByTestId("bay-PRR-J2")).not.toHaveAttribute("data-status", "waiting");
  await expect(page.getByTestId("bay-PRR-J6")).toHaveAttribute("data-status", "waiting");
});

test("glitch: Space on a focused button also toggled playback", async ({ page }) => {
  await openLab(page);
  await page.getByTestId("option-expedite").focus();
  await page.keyboard.press("Space");
  await expect(page.getByTestId("option-expedite")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("play-toggle")).toHaveAttribute("aria-label", "Play replay");
  await page.locator("body").click({ position: { x: 5, y: 300 } });
  await page.keyboard.press("Space");
  await expect(page.getByTestId("play-toggle")).toHaveAttribute("aria-label", "Pause replay");
});

test("glitch: scrubbing during playback kept playing", async ({ page }) => {
  await openLab(page);
  await page.getByTestId("play-toggle").click();
  await expect(page.getByTestId("play-toggle")).toHaveAttribute("aria-label", "Pause replay");
  await page.getByTestId("scrubber").fill("4");
  await expect(page.getByTestId("play-toggle")).toHaveAttribute("aria-label", "Play replay");
  await expect(page.getByTestId("day-label")).toHaveText(/^Day 4 of/);
});

test("glitch: leaving the tab reset the Lab", async ({ page }) => {
  await openLab(page);
  await page.getByTestId("add-donor-repair").click();
  await expect(page.getByTestId("qty-transfer")).toHaveText("2");
  await page.getByTestId("option-wait").click();
  await page.getByTestId("tab-replenishment").click();
  await page.getByTestId("tab-lab").click();
  await expect(page.getByTestId("add-donor-repair")).toHaveText(/Remove donor repair/);
  await expect(page.getByTestId("qty-transfer")).toHaveText("2");
  await expect(page.getByTestId("option-wait")).toHaveAttribute("aria-pressed", "true");
});

test("rapid donor clicks settle on the last input with one run identity", async ({ page }) => {
  await openLab(page);
  for (let i = 0; i < 5; i++) await page.getByTestId("add-donor-repair").click({ force: true });
  await expect(page.getByTestId("run-line")).toHaveAttribute("data-loading", "false");
  const pressed = await page.getByTestId("add-donor-repair").getAttribute("aria-pressed");
  await expect(page.getByTestId("qty-transfer")).toHaveText(pressed === "true" ? "2" : "3");
  const runId = ((await page.getByTestId("run-line").textContent()) ?? "").match(/run-\d{5}/)![0];
  await expect(page.getByTestId("scene")).toHaveAttribute("data-run", runId);
});

test("walk-in spike: expedite sends only kits that complete a job", async ({ page }) => {
  await openLab(page);
  await page.getByTestId("spike-select").selectOption("2");
  await expect(page.getByTestId("run-line")).toHaveAttribute("data-loading", "false");
  await expect(page.getByTestId("qty-expedite")).toHaveText("5");
  await expect(page.getByTestId("job-row-PRR-X1")).toBeVisible();
});

test("explain why the recommendation changed after the donor edit", async ({ page }) => {
  await openLab(page);
  await page.getByTestId("add-donor-repair").click();
  await expect(page.getByTestId("qty-transfer")).toHaveText("2");
  await page.getByTestId("data-methods").locator("summary").click();
  await page.getByTestId("explain-why_changed").click();
  await expect(page.getByTestId("explain-answer")).toContainText("45 + 15 x 12 = 225");
  await expect(page.getByTestId("explain-answer")).toContainText("45 + 15 x 18 = 315");
});

test("disabled controls say why, and the 2D fallback shows the same run", async ({ page }) => {
  await openLab(page, "&webgl=off");
  await expect(page.getByTestId("webgl-fallback")).toBeVisible();
  await expect(page.getByTestId("fallback-badge")).toBeVisible();
  await expect(page.getByTestId("view-service")).toBeDisabled();
  await expect(page.getByTestId("view-service")).toHaveAttribute("title", /need WebGL/);
  await page.getByTestId("option-wait").click();
  await expect(page.getByTestId("inspect-jobs")).toBeDisabled();
  await expect(page.getByTestId("inspect-jobs")).toHaveAttribute("title", /readies no job sooner/);
});

test("definitions are one click away and state scope, unit, and direction", async ({ page }) => {
  await openLab(page);
  await page.getByTestId("def-waiting_job_days").click();
  await expect(page.getByTestId("def-text-waiting_job_days")).toContainText("Five jobs due on day 1 and ready on day 7 are 30 waiting job-days");
  await expect(page.getByTestId("def-text-waiting_job_days")).toContainText("Lower is better");
});
