// Capture dashboard screenshots for review. Needs `make dev` running.
// Usage: node scripts/screenshots.mjs <out-dir> [width] [height] [steps...]
// Steps: lab, lab-loaded, lab-trace, lab-donor, lab-replay, lab-tie, compare, compare-detail, loss-case, opening,
//        replenishment, benchmark, lifecycle, fallback, reduced
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";

const [out = "shots", w = "1440", h = "900", ...steps] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const base = process.env.RRP_UI_URL ?? "http://localhost:5173";
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
const page = await browser.newPage({ viewport: { width: Number(w), height: Number(h) } });
const errors = [];
page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
page.on("console", (m) => m.type() === "error" && errors.push(`console: ${m.text()}`));
const settle = () => page.waitForTimeout(1500);
const shot = async (name) => { await settle(); await page.screenshot({ path: `${out}/${name}-${w}x${h}.png` }); console.log(`saved ${out}/${name}-${w}x${h}.png`); };

const all = steps.length ? steps : ["lab", "lab-trace", "lab-donor", "lab-replay", "lab-tie", "opening", "replenishment", "benchmark", "loss-case", "fallback", "reduced"];
for (const s of all) {
  if (s === "lab") { await page.goto(`${base}/?view=lab`); await shot("lab"); }
  if (s === "lab-loaded") { await page.goto(`${base}/?view=lab`); await page.getByTestId("load-interview").first().click(); await page.getByTestId("recommendation").waitFor(); await shot("lab-loaded"); }
  if (s === "lab-trace") { await page.goto(`${base}/?view=lab`); await page.getByTestId("qty-transfer").waitFor(); await page.getByTestId("bay-PRR-J3").click(); await shot("lab-service"); await page.getByTestId("trace-kit").click(); await shot("lab-trace"); }
  if (s === "lab-replay") { await page.goto(`${base}/?view=lab&option=transfer&day=1`); await page.getByTestId("rec-headline").waitFor(); await page.getByTestId("inspect-jobs").click(); await page.locator(".ld-replay").scrollIntoViewIfNeeded(); await page.waitForTimeout(1200); await shot("lab-replay"); }
  if (s === "lab-tie") { await page.getByTestId("set-break-even").click(); await page.getByTestId("tie-note").waitFor(); await page.getByTestId("tie-note").scrollIntoViewIfNeeded(); await shot("lab-tie"); }
  if (s === "loss-case") { await page.goto(`${base}/?view=benchmark`); await page.getByTestId("loss-case").click(); await page.getByTestId("reconcile-text").waitFor({ timeout: 30000 }); await page.waitForTimeout(1500); await shot("loss-case"); }
  if (s === "reduced") { await page.emulateMedia({ reducedMotion: "reduce" }); await page.goto(`${base}/?view=lab`); await page.getByTestId("qty-transfer").waitFor(); await page.getByTestId("follow-shipment").click(); await page.waitForTimeout(2500); await shot("reduced"); }
  if (s === "lab-donor") { await page.getByTestId("add-donor-repair").click(); await page.getByTestId("donor-change").waitFor(); await shot("lab-donor"); }
  if (s === "compare") { await page.goto(`${base}/?view=benchmark`); await page.getByTestId("jump-difference").waitFor({ timeout: 30000 }); await page.getByTestId("jump-difference").click(); await shot("compare"); }
  if (s === "opening") { await page.goto(`${base}/?view=opening`); await page.waitForSelector("[data-testid=opening-ready]", { timeout: 120000 }); await shot("opening"); }
  if (s === "replenishment") { await page.goto(`${base}/?view=replenishment`); await page.waitForSelector("[data-testid=replenishment-ready]", { timeout: 60000 }); await shot("replenishment"); }
  if (s === "benchmark") { await page.goto(`${base}/?view=benchmark`); await page.waitForSelector("[data-testid=benchmark-ready]", { timeout: 60000 }); await shot("benchmark"); }
  if (s === "compare-detail") { await page.goto(`${base}/?view=benchmark&dataset=external&seed=50008&a=adaptive_rule&b=rolling_horizon&day=0`); await page.getByTestId("difference-panel").waitFor({ timeout: 30000 }); await page.getByTestId("difference-panel").scrollIntoViewIfNeeded(); await shot("compare-detail"); }
  if (s === "lifecycle") { await page.goto(`${base}/?view=benchmark`); await page.waitForSelector("[data-testid=benchmark-ready]", { timeout: 60000 }); await page.getByTestId("more-results").locator("summary").click(); await page.getByTestId("lifecycle").scrollIntoViewIfNeeded(); await shot("lifecycle"); }
  if (s === "fallback") { await page.goto(`${base}/?view=lab&webgl=off`); await page.getByTestId("load-interview").first().click(); await page.getByTestId("recommendation").waitFor(); await shot("fallback"); }
}
console.log(errors.length ? errors.join("\n") : "no console errors");
await browser.close();
