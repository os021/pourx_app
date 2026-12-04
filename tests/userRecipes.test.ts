import { expect, test } from "vitest";
import {
  FACTORY_TEMPLATES, loadKnownIds, loadUserRecipes, newId, ratioOf, rememberId, saveUserRecipes,
  template, toStages, totalSeconds, validate, withEdits, type UserRecipe, type UserStep,
} from "../src/lib/userRecipes";

class MemoryStorage {
  data = new Map<string, string>();
  getItem(k: string) { return this.data.get(k) ?? null; }
  setItem(k: string, v: string) { this.data.set(k, v); }
  removeItem(k: string) { this.data.delete(k); }
  clear() { this.data.clear(); }
  key() { return null; }
  get length() { return this.data.size; }
}
const throwing = {
  getItem() { throw new Error("blocked"); },
  setItem() { throw new Error("blocked"); },
} as unknown as Storage;

const base = (): UserRecipe => template(15, 250, "a");
const withSteps = (steps: UserStep[]): UserRecipe => ({ ...base(), steps });
const pour = (targetG: number, seconds = 10): UserStep => ({ kind: "pour", targetG, seconds });
const wait = (seconds = 10): UserStep => ({ kind: "wait", seconds });
const stir = (seconds = 10): UserStep => ({ kind: "stir", seconds });

test("RCP-3 template 15/250", () => {
  const r = template(15, 250, "x");
  expect(r.name).toBe("15 g → 250 g");
  expect(r.steps).toEqual([pour(30, 10), wait(30), pour(150, 40), wait(5), pour(250, 30)]);
  expect(totalSeconds(r)).toBe(115);
  expect(ratioOf(r)).toBeCloseTo(16.6667, 3);
});

test("RCP-3 template 18/300", () => {
  const t = template(18, 300, "x").steps;
  expect(t.filter((s) => s.kind === "pour").map((s) => (s as { targetG: number }).targetG)).toEqual([35, 180, 300]);
});

test("RCP-3 factory templates are valid", () => {
  expect(FACTORY_TEMPLATES.balanced).toHaveLength(5);
  expect(FACTORY_TEMPLATES.strong).toHaveLength(9);
  expect(FACTORY_TEMPLATES.sour).toHaveLength(13);
  for (const steps of Object.values(FACTORY_TEMPLATES)) {
    expect(validate({ id: "f", name: "f", doseG: 20, waterG: 300, steps })).toEqual([]);
  }
  expect(validate(base())).toEqual([]);
});

test("RCP-4 toStages", () => {
  expect(toStages(base())).toEqual([
    { kind: "start", time_s: 0, weight_g: 0 },
    { kind: "pour", time_s: 10, weight_g: 30 },
    { kind: "wait", time_s: 40, weight_g: 30 },
    { kind: "pour", time_s: 80, weight_g: 150 },
    { kind: "wait", time_s: 85, weight_g: 150 },
    { kind: "pour", time_s: 115, weight_g: 250 },
  ]);
  const s = toStages(withSteps([pour(30), stir(5), pour(250)]));
  expect(s[2]).toEqual({ kind: "stir", time_s: 15, weight_g: 30 });
});

test("RCP-2 rules each give a message", () => {
  const bad: UserRecipe[] = [
    { ...base(), name: "  " },
    { ...base(), doseG: 0 },
    { ...base(), waterG: 0 },
    withSteps([]),
    withSteps(Array.from({ length: 16 }, (_, i) => (i % 2 === 0 ? pour(250 - 2 * (15 - i)) : wait()))),
    withSteps([wait(), pour(250)]),
    withSteps([pour(30), pour(250)]),
    withSteps([pour(30), wait(), stir(), pour(250)]),
    withSteps([pour(30), wait(), pour(250), wait()]),
    withSteps([pour(100), wait(), pour(100), wait(), pour(250)]),
    withSteps([pour(30), wait(), pour(200)]),
    withSteps([pour(30, 0), wait(), pour(250)]),
    withSteps([pour(30, 601), wait(), pour(250)]),
    withSteps([pour(30), wait(1.5), pour(250)]),
    { ...base(), waterG: 2000.1, steps: [pour(2000.1)] },
    withSteps([pour(30.05), wait(), pour(250)]),
  ];
  for (const r of bad) expect(validate(r).length, JSON.stringify(r)).toBeGreaterThan(0);
  expect(validate({ ...base(), waterG: 2000, steps: [pour(2000)] })).toEqual([]);
});

test("RCP-1 storage", () => {
  expect(loadUserRecipes(null)).toEqual([]);
  const s = new MemoryStorage();
  s.setItem("pourx.userRecipes", "{nope");
  expect(loadUserRecipes(s)).toEqual([]);
  const a = template(15, 250, "a"), b = template(20, 300, "b");
  s.setItem("pourx.userRecipes", JSON.stringify([a, { id: 1 }, b]));
  expect(loadUserRecipes(s)).toEqual([a, b]);
  const s2 = new MemoryStorage();
  saveUserRecipes(s2, [a]);
  expect(loadUserRecipes(s2)).toEqual([a]);
  expect(loadUserRecipes(throwing)).toEqual([]);
  expect(() => saveUserRecipes(throwing, [a])).not.toThrow();
});

test("RCP-5 withEdits", () => {
  const saved = base();
  let n = 0;
  const mk = () => `new${++n}`;
  expect(withEdits(saved, { ...saved, name: "Other" }, mk)).toEqual({ ...saved, name: "Other" });
  const changed = { ...saved, steps: [...saved.steps.slice(0, 4), pour(240, 30)] };
  expect(withEdits(saved, changed, mk)).toEqual({ ...changed, id: "new1" });
});

test("RCP-5 newId", () => {
  expect(newId()).toMatch(/^[0-9a-f]{32}$/);
  expect(newId((a) => a.fill(255))).toBe("f".repeat(32));
});

test("RCP-5 known ids", () => {
  const s = new MemoryStorage();
  expect(loadKnownIds(s)).toEqual({});
  const r = base();
  const k = rememberId(s, {}, r);
  expect(k).toEqual({ a: { name: r.name, steps: r.steps } });
  expect(loadKnownIds(s)).toEqual(k);
  s.setItem("pourx.knownIds", "garbage");
  expect(loadKnownIds(s)).toEqual({});
  expect(loadKnownIds(throwing)).toEqual({});
  expect(() => rememberId(throwing, {}, r)).not.toThrow();
});
