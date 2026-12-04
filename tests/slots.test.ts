import { expect, test } from "vitest";
import { BUILT_IN } from "../src/lib/recipes";
import {
  assumedSlot, FACTORY_IDS, guideSteps, knownFirstPour, matchSlot, slotContent, slotLabel, withFactoryFallback, type SlotContent,
} from "../src/lib/slots";
import type { UserRecipe, UserStep } from "../src/lib/userRecipes";

const id = (n: string) => n.padEnd(32, "0");
const pourStep = (targetG: number): UserStep => ({ kind: "pour", targetG, seconds: 10 });
const user = (name: string, first: number, cur = true): SlotContent => ({
  kind: "user", id: id("aa"), name, steps: [pourStep(first), { kind: "stir", seconds: 5 }], current: cur,
});
const balanced: SlotContent = { kind: "factory", name: "balanced" };

test("RCP-10 factory ids", () => {
  expect(FACTORY_IDS[id("02")]).toBe("strong");
  expect(FACTORY_IDS[id("01")]).toBe("balanced");
  expect(FACTORY_IDS[id("03")]).toBe("sour");
});

test("RCP-10 slotContent resolves ids", () => {
  const r: UserRecipe = { id: id("aa"), name: "New", doseG: 20, waterG: 300, steps: [pourStep(300)] };
  const known = { [id("aa")]: { name: "Old", steps: [pourStep(40)] }, [id("bb")]: { name: "Prev", steps: [pourStep(50)] } };
  expect(slotContent(null, known, [r])).toEqual({ kind: "unread" });
  expect(slotContent(id("01"), known, [r])).toEqual({ kind: "factory", name: "balanced" });
  expect(slotContent(id("aa"), known, [r])).toEqual({ kind: "user", id: id("aa"), name: "New", steps: r.steps, current: true });
  expect(slotContent(id("bb"), known, [r])).toEqual({ kind: "user", id: id("bb"), name: "Prev", steps: [pourStep(50)], current: false });
  expect(slotContent(id("cc"), known, [r])).toEqual({ kind: "other" });
});

test("RCP-10 slotLabel", () => {
  expect(slotLabel({ kind: "unread" })).toBe("–");
  expect(slotLabel(user("Mine", 30))).toBe("Mine");
  expect(slotLabel(user("Mine", 30, false))).toBe("Mine (old version)");
  expect(slotLabel({ kind: "factory", name: "strong" })).toBe("Strong");
  expect(slotLabel(balanced)).toBe("Balanced");
  expect(slotLabel({ kind: "factory", name: "sour" })).toBe("Sour");
  expect(slotLabel({ kind: "other" })).toBe("Unknown recipe");
});

test("RCP-9 assumedSlot", () => {
  expect(assumedSlot(2, 0, 599_000, 1)).toBe(2);
  expect(assumedSlot(2, 0, 600_000, 1)).toBe(2);
  expect(assumedSlot(2, 0, 601_000, 1)).toBe(1);
  expect(assumedSlot(2, null, 1000, 3)).toBe(3);
});

test("RCP-10 matchSlot", () => {
  const slots = [user("A", 30), balanced, user("B", 35)];
  expect(matchSlot(slots, BUILT_IN, 29.6, 30.4)).toBe(1);
  expect(matchSlot(slots, BUILT_IN, 34.8, 35.3)).toBe(3);
  expect(matchSlot(slots, BUILT_IN, 39.9, 41)).toBe(2);
  expect(matchSlot([user("A", 30), user("B", 30), balanced], BUILT_IN, 29.6, 30.4)).toBeNull();
  expect(matchSlot([{ kind: "unread" }, { kind: "other" }, balanced], BUILT_IN, 10, 20)).toBeNull();
});

test("RCP-10 matchSlot factory uses learned target", () => {
  const learned = { ...BUILT_IN, balanced: { name: "balanced" as const, steps: [{ kind: "pour" as const, targetG: 45 }] } };
  expect(matchSlot([balanced, { kind: "other" }, { kind: "other" }], learned, 44, 46)).toBe(1);
  expect(matchSlot([balanced, { kind: "other" }, { kind: "other" }], learned, 39.9, 41)).toBeNull();
});

test("RCP-10 guideSteps", () => {
  expect(guideSteps(user("A", 30), BUILT_IN)).toEqual([
    { kind: "pour", targetG: 30 },
    { kind: "wait", seconds: 5 },
  ]);
  expect(guideSteps(balanced, BUILT_IN)).toBe(BUILT_IN.balanced.steps);
  expect(guideSteps({ kind: "other" }, BUILT_IN)).toEqual([]);
  expect(guideSteps({ kind: "unread" }, BUILT_IN)).toEqual([]);
});

test("LG-3 unread slot falls back to its factory recipe", () => {
  expect(withFactoryFallback({ kind: "unread" }, 1)).toEqual({ kind: "factory", name: "strong" });
  expect(withFactoryFallback({ kind: "unread" }, 2)).toEqual({ kind: "factory", name: "balanced" });
  expect(withFactoryFallback({ kind: "unread" }, 3)).toEqual({ kind: "factory", name: "sour" });
  expect(withFactoryFallback({ kind: "other" }, 1)).toEqual({ kind: "other" });
  expect(withFactoryFallback(balanced, 3)).toBe(balanced);
});

test("RCP-9 knownFirstPour only for exact targets", () => {
  expect(knownFirstPour(user("Mine", 30), BUILT_IN)).toBe(30);
  expect(knownFirstPour(balanced, BUILT_IN)).toBe(40);
  expect(knownFirstPour({ kind: "factory", name: "strong" }, BUILT_IN)).toBeNull(); // only the template
  expect(knownFirstPour({ kind: "other" }, BUILT_IN)).toBeNull();
  expect(knownFirstPour({ kind: "unread" }, BUILT_IN)).toBeNull();
});
