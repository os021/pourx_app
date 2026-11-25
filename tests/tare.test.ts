import { expect, test } from "vitest";
import { net } from "../src/lib/tare";

test("brw_1_tare", () => {
  expect(net(182.0, 182.0)).toBe(0);
  expect(net(200.0, 182.0)).toBe(18);
  expect(net(-130.7, 0)).toBe(-130.7);
  expect(net(0.3, 0.1)).toBe(0.2); // no floating-point noise
  expect(Object.is(net(5.0, 5.0), -0)).toBe(false);
});
