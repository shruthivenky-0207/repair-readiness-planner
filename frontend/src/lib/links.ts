/**
 * Share links. Four views share one scenario, so the scenario parameters (inputs, plan, day, job, baseline)
 * stay in the address on every view. The Forecast & Impact evidence sections add their own parameters.
 */
export type ViewId = "leadership" | "planner" | "twin" | "forecast";
export const VIEW_IDS: ViewId[] = ["leadership", "planner", "twin", "forecast"];
export type SectionId = "opening" | "benchmark" | "replenishment";

/** Scenario state, kept on every view. */
export const SCENARIO_PARAMS = ["delay", "donor", "walkins", "cost", "tlead", "elead", "option", "day", "job", "base"];
/** Forecast & Impact evidence sections. */
const SECTION_PARAMS = ["sec", "dataset", "seed", "a", "b", "bday", "baseline"];
const GLOBAL = ["view", "webgl"];

/**
 * Earlier builds had four different tabs. Rewrite their links once, before anything reads the address:
 * the Lab opens the Digital Twin with the same inputs; Opening Stock, Replenishment, and Policy Benchmark open
 * their evidence section inside Forecast & Impact. A benchmark link that kept view=lab also opens the benchmark.
 */
export function migrateUrl(): void {
  const url = new URL(window.location.href);
  const q = url.searchParams;
  const v = q.get("view");
  const benchOnly = ["dataset", "seed", "a", "b", "baseline"].some((k) => q.has(k));
  const labOnly = ["delay", "donor", "cost", "walkins", "option", "bay"].some((k) => q.has(k));
  let changed = false;
  const toSection = (sec: SectionId) => {
    q.set("view", "forecast");
    q.set("sec", sec);
    if (sec === "benchmark" && q.has("day")) { q.set("bday", q.get("day")!); q.delete("day"); }
    changed = true;
  };
  if ((v === "lab" || v === null) && benchOnly && !labOnly) toSection("benchmark");
  else if (v === "benchmark") toSection("benchmark");
  else if (v === "opening") toSection("opening");
  else if (v === "replenishment") toSection("replenishment");
  else if (v === "lab") { q.set("view", "twin"); q.delete("bay"); changed = true; }
  if (changed) window.history.replaceState(null, "", url);
}

export function viewFromUrl(search: string): ViewId {
  const v = new URLSearchParams(search).get("view");
  return (VIEW_IDS as string[]).includes(v ?? "") ? (v as ViewId) : "leadership";
}

export function sectionFromUrl(): SectionId | null {
  const s = new URLSearchParams(window.location.search).get("sec");
  return s === "opening" || s === "benchmark" || s === "replenishment" ? s : null;
}

/**
 * Rewrite the address for `view`, keeping the scenario parameters plus `extra`. Section parameters survive
 * only on Forecast & Impact.
 */
export function setViewParams(view: ViewId, extra: Record<string, string | number | null | undefined> = {}) {
  const url = new URL(window.location.href);
  const keep = new Set([...GLOBAL, ...SCENARIO_PARAMS, ...(view === "forecast" ? SECTION_PARAMS : [])]);
  for (const k of [...url.searchParams.keys()]) if (!keep.has(k)) url.searchParams.delete(k);
  url.searchParams.set("view", view);
  for (const [k, v] of Object.entries(extra)) {
    if (v === null || v === undefined || v === "") url.searchParams.delete(k);
    else url.searchParams.set(k, String(v));
  }
  window.history.replaceState(null, "", url);
}

/** Set or clear parameters without changing the view. */
export function setParams(extra: Record<string, string | number | null | undefined>) {
  const url = new URL(window.location.href);
  for (const [k, v] of Object.entries(extra)) {
    if (v === null || v === undefined || v === "") url.searchParams.delete(k);
    else url.searchParams.set(k, String(v));
  }
  window.history.replaceState(null, "", url);
}

export function param(name: string): string | null {
  return new URLSearchParams(window.location.search).get(name);
}

export async function copyLink(): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(window.location.href);
    return true;
  } catch {
    return false;
  }
}
