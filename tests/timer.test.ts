import { expect, test } from "vitest";
import { elapsedMs, idle, reset, start, stop } from "../src/lib/timer";

test("brw_2_timer", () => {
  expect(elapsedMs(idle, 5000)).toBe(0);
  let t = start(idle, 1000);
  expect(t.running).toBe(true);
  expect(elapsedMs(t, 2500)).toBe(1500);
  t = stop(t, 4000);
  expect(t.running).toBe(false);
  expect(elapsedMs(t, 9999)).toBe(3000);
  t = start(t, 10000);
  expect(elapsedMs(t, 11500)).toBe(4500);
  t = reset();
  expect(t.running).toBe(false);
  expect(elapsedMs(t, 20000)).toBe(0);
});

test("brw_2_start_stop_idempotent", () => {
  const t = start(idle, 1000);
  expect(start(t, 3000)).toEqual(t); // starting a running timer changes nothing
  expect(stop(idle, 3000)).toEqual(idle); // stopping a stopped timer changes nothing
});
