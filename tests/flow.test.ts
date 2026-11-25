import { expect, test } from "vitest";
import { flowRate, FLOW_WINDOW_MS, type Sample } from "../src/lib/flow";

const line = (from: number, to: number, step: number, gPerS: number): Sample[] => {
  const out: Sample[] = [];
  for (let t = from; t <= to; t += step) out.push({ t, g: (t / 1000) * gPerS });
  return out;
};

test("brw_3_flow_linear", () => {
  expect(FLOW_WINDOW_MS).toBe(2000);
  const f = flowRate(line(0, 2000, 200, 5), 2000);
  expect(f).not.toBeNull();
  expect(f!).toBeCloseTo(5, 2);
});

test("brw_3_flow_window", () => {
  // 0..3000 ms flat at 0 g/s, then 3000..5000 ms at 4 g/s: only the last 2 s count.
  const flat: Sample[] = line(0, 3000, 200, 0);
  const rising: Sample[] = line(3200, 5000, 200, 4).map((s) => ({ t: s.t, g: s.g - 12.8 }));
  const f = flowRate([...flat, ...rising], 5000);
  expect(f!).toBeCloseTo(4, 2);
});

test("brw_3_too_few", () => {
  expect(flowRate([], 1000)).toBeNull();
  expect(flowRate([{ t: 1000, g: 5 }], 1000)).toBeNull();
  expect(flowRate([{ t: 900, g: 5 }, { t: 1000, g: 6 }], 1000)).toBeNull();
});

test("brw_3_same_timestamp", () => {
  const pairs: Sample[] = [];
  for (let t = 0; t <= 2000; t += 400) {
    pairs.push({ t, g: t / 100 }, { t, g: t / 100 + 0.1 });
  }
  const f = flowRate(pairs, 2000);
  expect(f).not.toBeNull();
  expect(Number.isFinite(f!)).toBe(true);
  expect(flowRate([{ t: 500, g: 1 }, { t: 500, g: 2 }, { t: 500, g: 3 }], 500)).toBeNull();
});

test("brw_3_negative_weights", () => {
  const f = flowRate(line(0, 2000, 200, -10), 2000);
  expect(f!).toBeCloseTo(-10, 2);
});
