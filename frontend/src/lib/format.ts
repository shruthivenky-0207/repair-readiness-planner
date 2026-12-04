export const money = (v: number, digits = 0) =>
  `$${v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
export const pct = (v: number, digits = 0) => `${(v * 100).toFixed(digits)}%`;
export const num = (v: number, digits = 0) => v.toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: digits });
export const shortName = (name: string) => name.replace(" Service Center", "").replace(" Regional DC", " DC").replace(" Upstream DC", " DC");
