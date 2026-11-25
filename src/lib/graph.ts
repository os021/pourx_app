import type { GraphPoint } from "./brew.svelte";

/** Points further apart than this are not joined: the scale was silent in between. */
export const GAP_MS = 1000;

export function segments(points: GraphPoint[]): GraphPoint[][] {
  const out: GraphPoint[][] = [];
  for (const p of points) {
    const last = out.at(-1);
    if (last && p.elapsedMs - last[last.length - 1].elapsedMs <= GAP_MS) last.push(p);
    else out.push([p]);
  }
  return out;
}
