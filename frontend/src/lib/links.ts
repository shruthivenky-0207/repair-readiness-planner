/**
 * Share links. Each view owns its query parameters; switching tabs drops the others so a copied
 * address always describes the screen it came from.
 */
export type ViewId = "lab" | "opening" | "replenishment" | "benchmark";

export const VIEW_PARAMS: Record<ViewId, string[]> = {
  lab: ["delay", "donor", "cost", "walkins", "option", "day", "bay"],
  opening: [],
  replenishment: [],
  benchmark: ["dataset", "seed", "a", "b", "day", "baseline"],
};
const GLOBAL = ["view", "webgl"];
const BENCH_ONLY = ["dataset", "seed", "a", "b", "baseline"];
const LAB_ONLY = ["delay", "donor", "cost", "walkins", "option", "bay"];

/**
 * The view a URL opens. Earlier builds wrote benchmark parameters while leaving view=lab in the address,
 * so a link with benchmark-only parameters and no Lab parameters opens Policy Benchmark.
 */
export function viewFromUrl(search: string): ViewId {
  const q = new URLSearchParams(search);
  const v = q.get("view");
  const hasBench = BENCH_ONLY.some((k) => q.has(k));
  const hasLab = LAB_ONLY.some((k) => q.has(k));
  if ((v === "lab" || v === null) && hasBench && !hasLab) return "benchmark";
  return v === "opening" || v === "replenishment" || v === "benchmark" || v === "lab" ? v : "lab";
}

/** Rewrite the address for `view`, keeping only that view's parameters plus `extra`. */
export function setViewParams(view: ViewId, extra: Record<string, string | number | null | undefined> = {}, keepExisting = true) {
  const url = new URL(window.location.href);
  const keep = new Set([...GLOBAL, ...VIEW_PARAMS[view]]);
  for (const k of [...url.searchParams.keys()]) if (!keep.has(k) || !keepExisting) if (k !== "webgl") url.searchParams.delete(k);
  url.searchParams.set("view", view);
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
