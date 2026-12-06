export const money = (v: number, digits = 0) => {
  const scale = 10 ** digits;
  const r = Math.round(Math.abs(v) * scale) / scale;
  const f = r.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return `${v < 0 && r > 0 ? "-" : ""}$${f}`;
};
export const pct = (v: number, digits = 0) => `${(v * 100).toFixed(digits)}%`;
export const num = (v: number, digits = 0) => v.toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: digits });
export const shortName = (name: string) => name.replace(" Service Center", "").replace(" Regional DC", " DC").replace(" Upstream DC", " DC");
