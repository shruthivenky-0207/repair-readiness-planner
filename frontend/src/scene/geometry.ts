import * as THREE from "three";
import type { Location } from "../api/types";

export const STATE_COLORS = {
  stock: "#0e6f7e",
  delay: "#b7791f",
  short: "#b3263a",
  go: "#1f7a4d",
  route: "#8c9aa5",
  ink: "#17232d",
  actuator: "#3f6e9e",
  kit: "#d9822b",
  transfer: "#0e6f7e",
  expedite: "#5a3fa0",
  standard: "#3f5a70",
};

export function modeColor(mode: string, delayed = false): string {
  if (delayed) return STATE_COLORS.delay;
  if (mode === "transfer") return STATE_COLORS.transfer;
  if (mode === "expedite") return STATE_COLORS.expedite;
  return STATE_COLORS.standard;
}

export function locPos(loc: Location): THREE.Vector3 {
  return new THREE.Vector3(loc.x, 0, loc.z);
}

export function routeCurve(a: Location, b: Location): THREE.QuadraticBezierCurve3 {
  const pa = locPos(a).setY(0.4);
  const pb = locPos(b).setY(0.4);
  const mid = pa.clone().add(pb).multiplyScalar(0.5);
  mid.y = 1.2 + pa.distanceTo(pb) * 0.12;
  return new THREE.QuadraticBezierCurve3(pa, mid, pb);
}

/** Fraction of the trip completed at continuous time t (days). */
export function tripFraction(t: number, dispatch: number, eta: number): number {
  const span = Math.max(eta - dispatch, 0.001);
  return Math.min(1, Math.max(0, (t - dispatch) / span));
}

export function hasWebGL(): boolean {
  if (typeof window === "undefined") return false;
  const params = new URLSearchParams(window.location.search);
  if (params.get("webgl") === "off") return false;
  try {
    const c = document.createElement("canvas");
    return !!(c.getContext("webgl2") || c.getContext("webgl"));
  } catch {
    return false;
  }
}
