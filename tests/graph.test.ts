import { expect, test } from "vitest";
import { GAP_MS, segments } from "../src/lib/graph";

test("brw_7_graph_breaks_at_gaps", () => {
  expect(GAP_MS).toBe(1000);
  expect(segments([])).toEqual([]);
  const a = { elapsedMs: 0, flow: 1 };
  const b = { elapsedMs: 200, flow: 2 };
  const c = { elapsedMs: 5000, flow: 3 }; // after a gap (scale dropped out)
  const d = { elapsedMs: 5200, flow: 4 };
  expect(segments([a, b, c, d])).toEqual([[a, b], [c, d]]);
  expect(segments([a, b])).toEqual([[a, b]]);
});
