/** Display formatting. Missing values show as "–". */
const MINUS = "−";

export const formatWeight = (g: number | null): string =>
  g === null ? "–" : g < 0 ? MINUS + (-g).toFixed(1) : g.toFixed(1);

export const formatTime = (ms: number): string => {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** Flow shows at 0.1 g/s; tiny negative noise reads as 0.0, not −0.0. */
export const formatFlow = (f: number | null): string =>
  f === null ? "–" : Math.abs(f) < 0.05 ? "0.0" : f < 0 ? MINUS + (-f).toFixed(1) : f.toFixed(1);

export const formatPercent = (p: number | null): string =>
  p === null ? "–" : `${Math.round(p * 100)} %`;

/** Brew ratio as "1:16.7" (water per coffee, one decimal). */
export const formatRatio = (r: number | null): string => (r === null ? "–" : `1:${r.toFixed(1)}`);
