// Capture dashboard screenshots for review. Needs `make dev` running.
// Usage: node scripts/screenshots.mjs <out-dir> [width] [height] [steps...]
// Steps: lab, lab-loaded, lab-donor, compare, opening, replenishment, benchmark, fallback, narrow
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

const all = steps.length ? steps : ["lab", "lab-loaded", "lab-donor", "compare", "opening", "replenishment", "benchmark"];
for (const s of all) {
  if (s === "lab") { await page.goto(`${base}/?view=lab`); await shot("lab"); }
  if (s === "lab-loaded") { await page.goto(`${base}/?view=lab`); await page.getByTestId("load-interview").first().click(); await page.getByTestId("recommendation").waitFor(); await shot("lab-loaded"); }
  if (s === "lab-donor") { await page.getByTestId("add-donor-repair").click(); await page.getByTestId("donor-change").waitFor(); await shot("lab-donor"); }
  if (s === "compare") { await page.goto(`${base}/?view=benchmark`); await page.getByTestId("jump-difference").waitFor({ timeout: 30000 }); await page.getByTestId("jump-difference").click(); await shot("compare"); }
  if (s === "opening") { await page.goto(`${base}/?view=opening`); await page.waitForSelector("[data-testid=opening-ready]", { timeout: 120000 }); await shot("opening"); }
  if (s === "replenishment") { await page.goto(`${base}/?view=replenishment`); await page.waitForSelector("[data-testid=replenishment-ready]", { timeout: 60000 }); await shot("replenishment"); }
  if (s === "benchmark") { await page.goto(`${base}/?view=benchmark`); await page.waitForSelector("[data-testid=benchmark-ready]", { timeout: 60000 }); await shot("benchmark"); }
  if (s === "compare-detail") { await page.goto(`${base}/?view=benchmark`); await page.getByTestId("jump-decisive").waitFor({ timeout: 30000 }); await page.getByTestId("jump-decisive").click(); await page.getByTestId("difference-panel").scrollIntoViewIfNeeded(); await shot("compare-detail"); }
  if (s === "lifecycle") { await page.goto(`${base}/?view=benchmark`); await page.waitForSelector("[data-testid=benchmark-ready]", { timeout: 60000 }); await page.getByTestId("bench-tab-lifecycle").click(); await shot("lifecycle"); }
  if (s === "fallback") { await page.goto(`${base}/?view=lab&webgl=off`); await page.getByTestId("load-interview").first().click(); await page.getByTestId("recommendation").waitFor(); await shot("fallback"); }
}
console.log(errors.length ? errors.join("\n") : "no console errors");
await browser.close();
