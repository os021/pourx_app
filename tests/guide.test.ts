import { expect, test } from "vitest";
import { guideView, stepIndex } from "../src/lib/guide";
import { BUILT_IN } from "../src/lib/recipes";
import type { Guide } from "../src/lib/types/Guide";

const g = (b0: number, timer_s = 0, pace: Guide["pace"] = "ok"): Guide => ({
  stage: b0 >> 4,
  step: ({ 0x0: "ready", 0x9: "pour", 0x2: "wait", 0x4: "done" } as const)[b0 & 0xf] ?? "unknown",
  timer_ms: timer_s * 1000,
  pace,
});
const balanced = BUILT_IN.balanced;
const sour = BUILT_IN.sour; // nothing learned yet

test("lg_5_step_index", () => {
  expect(stepIndex(g(0x00))).toBeNull();
  expect(stepIndex(g(0x09))).toBe(0);
  expect(stepIndex(g(0x12))).toBe(1);
  expect(stepIndex(g(0x19))).toBe(2);
  expect(stepIndex(g(0x22))).toBe(3);
  expect(stepIndex(g(0x29))).toBe(4);
  expect(stepIndex(g(0x34), 5)).toBe(5);
});

test("lg_6_texts_known_recipe", () => {
  expect(guideView(g(0x00), 0, balanced, null).title).toBe("Start pouring");
  const bloom = guideView(g(0x09, 0.2), 14.6, balanced, null);
  expect(bloom.title).toBe("Pour to 40 g");
  expect(bloom.stage).toBe("Stage 1 of 3");
  expect(bloom.target).toBe(40);
  const wait = guideView(g(0x12, 6.4), 51.5, balanced, 400);
  expect(wait.title).toBe("Wait 0:24");
  expect(wait.stage).toBe("Stage 1 of 3");
  expect(wait.pace).toBeNull();
  const main = guideView(g(0x19, 40, "faster"), 182.5, balanced, null);
  expect(main.title).toBe("Pour to 180 g");
  expect(main.stage).toBe("Stage 2 of 3");
  expect(main.pace).toBe("Pour faster");
  expect(guideView(g(0x29, 120, "slower"), 250, balanced, null).pace).toBe("Slow down");
  expect(main.total).toBe(300);
  expect(main.progress!).toBeCloseTo(182.5 / 300, 5);
  const done = guideView(g(0x34, 131.1), 304.4, balanced, null);
  expect(done.title).toBe("Done");
  expect(done.stage).toBe("");
});

test("lg_6_wait_countdown_never_negative", () => {
  expect(guideView(g(0x12, 45), 51.5, balanced, 400).title).toBe("Wait 0:00");
});

test("lg_6_texts_unknown_recipe", () => {
  const pour = guideView(g(0x19, 40), 120, sour, null);
  expect(pour.title).toBe("Pour (target not known yet)");
  expect(pour.stage).toBe("Stage 2");
  expect(pour.target).toBeNull();
  expect(pour.total).toBeNull();
  expect(pour.progress).toBeNull();
  expect(guideView(g(0x12, 6), 51.5, sour, 0).title).toBe("Wait");
  expect(guideView(g(0x17), 0, balanced, null).title).toBe("Follow the light");
});
