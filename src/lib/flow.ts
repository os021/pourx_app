/** Flow rate (BRW-3): least-squares slope of net weight over the last 2 s, in g/s. */
export type Sample = { t: number; g: number };

export const FLOW_WINDOW_MS = 2000;
const MIN_SPAN_MS = 300;

export function flowRate(samples: Sample[], now: number): number | null {
  const w = samples.filter((s) => s.t > now - FLOW_WINDOW_MS && s.t <= now);
  if (w.length < 2) return null;
  const span = w[w.length - 1].t - w[0].t;
  if (span < MIN_SPAN_MS) return null;

  const n = w.length;
  const mt = w.reduce((a, s) => a + s.t, 0) / n;
  const mg = w.reduce((a, s) => a + s.g, 0) / n;
  let num = 0;
  let den = 0;
  for (const s of w) {
    num += (s.t - mt) * (s.g - mg);
    den += (s.t - mt) ** 2;
  }
  if (den === 0) return null;
  return (num / den) * 1000;
}
