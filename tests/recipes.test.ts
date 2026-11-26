import { expect, test } from "vitest";
import { BUILT_IN, Learner, loadRecipes, saveRecipe, targetFrom, type Recipe } from "../src/lib/recipes";
import { COMPLETE, loadCapture, STOPPED_IN_STAGE_2, STOPPED_IN_STAGE_3 } from "./fixtures";

const BALANCED_STEPS = [
  { kind: "pour", targetG: 40 },
  { kind: "wait", seconds: 30 },
  { kind: "pour", targetG: 180 },
  { kind: "wait", seconds: 5 },
  { kind: "pour", targetG: 300 },
];

class MemoryStorage {
  data = new Map<string, string>();
  getItem(k: string) { return this.data.get(k) ?? null; }
  setItem(k: string, v: string) { this.data.set(k, v); }
  removeItem(k: string) { this.data.delete(k); }
  clear() { this.data.clear(); }
  key() { return null; }
  get length() { return this.data.size; }
}

function learnFrom(file: string, name: "sour" | "balanced" | "strong" = "sour"): Recipe | null {
  const learner = new Learner();
  for (const r of loadCapture(file)) if (r.guide) learner.observe(r.guide, r.weightG);
  return learner.result(name);
}

test("lg_3_balanced_built_in", () => {
  expect(BUILT_IN.balanced).toEqual({ name: "balanced", steps: BALANCED_STEPS });
  expect(BUILT_IN.sour.steps).toEqual([]);
  expect(BUILT_IN.strong.steps).toEqual([]);
});

test("lg_4_learns_balanced_from_capture", () => {
  expect(learnFrom(COMPLETE, "strong")).toEqual({ name: "strong", steps: BALANCED_STEPS });
});

test("lg_4_incomplete_not_saved", () => {
  expect(learnFrom(STOPPED_IN_STAGE_3)).toBeNull();
  expect(learnFrom(STOPPED_IN_STAGE_2)).toBeNull();
});

test("lg_4_round_up_to_5", () => {
  expect(targetFrom(179.6)).toBe(180);
  expect(targetFrom(180.0)).toBe(180);
  expect(targetFrom(39.1)).toBe(40);
  expect(targetFrom(299.8)).toBe(300);
});

test("lg_4_new_brew_resets_learner", () => {
  const learner = new Learner();
  const capture = loadCapture(COMPLETE);
  for (const r of capture) if (r.guide) learner.observe(r.guide, r.weightG);
  // A second brew starting (ready again) forgets the finished one until it completes too.
  learner.observe({ stage: 0, step: "ready", timer_ms: 0, pace: "ok" }, 0);
  expect(learner.result("sour")).toBeNull();
});

test("lg_4_storage", () => {
  const s = new MemoryStorage();
  expect(loadRecipes(s)).toEqual(BUILT_IN);
  const sour: Recipe = { name: "sour", steps: [{ kind: "pour", targetG: 50 }, { kind: "wait", seconds: 20 }] };
  saveRecipe(s, sour);
  expect(loadRecipes(s)).toEqual({ ...BUILT_IN, sour });

  s.setItem("pourx.recipes", "{oops");
  expect(loadRecipes(s)).toEqual(BUILT_IN);
  s.setItem("pourx.recipes", JSON.stringify({ sour: { name: "sour", steps: [{ kind: "pour", targetG: "x" }] } }));
  expect(loadRecipes(s)).toEqual(BUILT_IN);

  expect(loadRecipes(null)).toEqual(BUILT_IN);
  const throwing = { getItem: () => { throw new Error("blocked"); } } as unknown as Storage;
  expect(loadRecipes(throwing)).toEqual(BUILT_IN);
  const throwingSet = { getItem: () => null, setItem: () => { throw new Error("full"); } } as unknown as Storage;
  expect(() => saveRecipe(throwingSet, sour)).not.toThrow();
});
