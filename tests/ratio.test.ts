import { expect, test } from "vitest";
import { progress, targetWater } from "../src/lib/ratio";

test("brw_5_ratio", () => {
  expect(targetWater(15, 16)).toBe(240);
  expect(progress(249.6, 240)!).toBeCloseTo(1.04, 5);
  expect(targetWater(null, 16)).toBeNull();
  expect(targetWater(15, null)).toBeNull();
  expect(targetWater(0, 16)).toBeNull();
  expect(targetWater(15, -1)).toBeNull();
  expect(targetWater(Number.NaN, 16)).toBeNull();
  expect(progress(10, null)).toBeNull();
  expect(progress(-5, 240)).toBe(0);
});
