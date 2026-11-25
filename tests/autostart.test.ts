import { expect, test } from "vitest";
import { AUTOSTART_THRESHOLD_G, shouldAutoStart } from "../src/lib/autostart";
import { idle, start } from "../src/lib/timer";

test("brw_4_autostart", () => {
  expect(AUTOSTART_THRESHOLD_G).toBe(1.0);
  expect(shouldAutoStart(true, idle, 1.2, "rising")).toBe(true);
  expect(shouldAutoStart(true, idle, 1.0, "rising")).toBe(true);
  expect(shouldAutoStart(true, idle, 0.8, "rising")).toBe(false);
  expect(shouldAutoStart(true, idle, 1.2, "steady")).toBe(false);
  expect(shouldAutoStart(true, start(idle, 0), 1.2, "rising")).toBe(false);
  expect(shouldAutoStart(false, idle, 1.2, "rising")).toBe(false);
});

test("brw_4_no_start_on_negative", () => {
  expect(shouldAutoStart(true, idle, -130.7, "rising")).toBe(false);
});

test("brw_4_no_start_when_paused", () => {
  // Stopped with time on the clock is a pause, not a fresh brew.
  const paused = { running: false, startedAt: null, accumulatedMs: 5000 };
  expect(shouldAutoStart(true, paused, 50, "rising")).toBe(false);
});
