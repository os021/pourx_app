import { expect, test } from "vitest";
import { BUILT_IN, forgetRecipe, Learner, loadRecipes, saveRecipe, targetFrom, type Recipe } from "../src/lib/recipes";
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

/** Feeds capture readings to a fresh learner. */
function learnFromReadings(readings: ReturnType<typeof loadCapture>): Recipe | null {
  const learner = new Learner();
  for (const r of readings) if (r.guide) learner.observe(r.guide, r.weightG);
  return learner.result("sour");
}

const b0 = (r: ReturnType<typeof loadCapture>[number]) => (r.guide ? (r.guide.stage << 4) | ({ ready: 0, pour: 9, wait: 2, done: 4, unknown: 7 } as const)[r.guide.step] : 0xff);

test("lg_4_join_mid_brew_not_saved", () => {
  const all = loadCapture(COMPLETE);
  const from = all.findIndex((r) => b0(r) === 0x19); // app connects during the stage-2 pour
  expect(learnFromReadings(all.slice(from))).toBeNull();
});

test("lg_4_gap_across_switch_not_saved", () => {
  // A Bluetooth gap swallowed the whole bloom wait: pour 0 is followed directly by pour 1.
  expect(learnFromReadings(loadCapture(COMPLETE).filter((r) => b0(r) !== 0x12))).toBeNull();
});

test("lg_4_unknown_step_not_saved", () => {
  const all = loadCapture(COMPLETE);
  const i = all.findIndex((r) => b0(r) === 0x19);
  const stir = { ...all[i], guide: { ...all[i].guide!, step: "unknown" as const } };
  expect(learnFromReadings([...all.slice(0, i), stir, ...all.slice(i)])).toBeNull();
});

test("lg_4_invalidate", () => {
  const learner = new Learner();
  const all = loadCapture(COMPLETE);
  const mid = all.findIndex((r) => b0(r) === 0x19) + 10; // during the stage-2 pour
  all.forEach((r, i) => {
    if (i === mid) learner.invalidate(); // e.g. the scale disconnected mid-brew
    if (r.guide) learner.observe(r.guide, r.weightG);
  });
  expect(learner.result("sour")).toBeNull();
});

test("lg_4_balanced_is_always_built_in", () => {
  const s = new MemoryStorage();
  s.setItem("pourx.recipes", JSON.stringify({ balanced: { name: "balanced", steps: [{ kind: "pour", targetG: 99 }] } }));
  expect(loadRecipes(s).balanced).toEqual(BUILT_IN.balanced);
});

test("lg_4_forget", () => {
  const s = new MemoryStorage();
  saveRecipe(s, { name: "sour", steps: [{ kind: "pour", targetG: 50 }] });
  forgetRecipe(s, "sour");
  expect(loadRecipes(s).sour).toEqual(BUILT_IN.sour);
});
