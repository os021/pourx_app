import { expect, test } from "vitest";
import { addStep, canSave, canSend, notFinite, moveStep, removeStep, sameRecipe, savedAfter, setKind } from "../src/lib/recipeEdit";
import { formatRatio } from "../src/lib/format";
import type { UserStep } from "../src/lib/userRecipes";

const steps: UserStep[] = [
  { kind: "pour", targetG: 40, seconds: 10 },
  { kind: "wait", seconds: 30 },
  { kind: "pour", targetG: 100, seconds: 20 },
];

test("ui_2_ratio_one_decimal", () => {
  expect(formatRatio(250 / 15)).toBe("1:16.7");
  expect(formatRatio(15)).toBe("1:15.0");
  expect(formatRatio(null)).toBe("–");
});

test("ui_2_add_step", () => {
  expect(addStep(steps, "pour")[3]).toEqual({ kind: "pour", targetG: 150, seconds: 10 });
  expect(addStep(steps, "wait")[3]).toEqual({ kind: "wait", seconds: 10 });
  expect(addStep([], "pour")[0]).toEqual({ kind: "pour", targetG: 50, seconds: 10 });
});

test("ui_2_remove_and_move_step", () => {
  expect(removeStep(steps, 1)).toHaveLength(2);
  expect(moveStep(steps, 0, 1).map((s) => s.kind)).toEqual(["wait", "pour", "pour"]);
  expect(moveStep(steps, 0, -1)).toBe(steps);
  expect(moveStep(steps, 2, 1)).toBe(steps);
  expect(steps).toHaveLength(3);
});

test("ui_2_set_kind", () => {
  expect(setKind(steps, 1, "stir")[1]).toEqual({ kind: "stir", seconds: 30 });
  expect(setKind(steps, 1, "pour")[1]).toEqual({ kind: "pour", targetG: 90, seconds: 30 });
  expect(setKind(steps, 0, "pour")).toBe(steps);
});

test("ui_2_same_recipe", () => {
  const r = { id: "a", name: "x", doseG: 15, waterG: 100, steps };
  expect(sameRecipe(r, structuredClone(r))).toBe(true);
  expect(sameRecipe(r, { ...r, name: "y" })).toBe(false);
  expect(sameRecipe(undefined, r)).toBe(false);
});

test("ui_2_saved_after_and_can_send", () => {
  const a = { id: "a", name: "x", doseG: 15, waterG: 100, steps };
  const b = { ...a, id: "b" };
  expect(savedAfter([a], [a], "a")).toBe(a);
  expect(savedAfter([a], [b], "a")).toBe(b);
  expect(savedAfter([], [a], "a")).toBe(a);
  expect(canSend(true, true, true)).toBe(true);
  expect(canSend(true, false, true)).toBe(false);
  expect(canSend(false, true, true)).toBe(false);
  expect(canSend(true, true, false)).toBe(false);
});

test("rcp_2_invalid_but_finite_draft_can_be_saved", () => {
  const invalid = { id: "a", name: "", doseG: 0, waterG: 100, steps: [{ kind: "wait" as const, seconds: 0.5 }] };
  expect(canSave(invalid)).toBe(true);
  expect(notFinite(invalid)).toEqual([]);
  expect(canSave({ id: "a", name: "x", doseG: 15, waterG: 100, steps: [] })).toBe(true);
});

test("rcp_2_not_finite_number_blocks_save_and_names_field", () => {
  const r = { id: "a", name: "x", doseG: NaN, waterG: Infinity, steps: [
    { kind: "pour" as const, targetG: NaN, seconds: 10 },
    { kind: "wait" as const, seconds: NaN },
  ] };
  expect(canSave(r)).toBe(false);
  expect(notFinite(r)).toEqual([
    "Coffee (g) is not a number.",
    "Water (g) is not a number.",
    "Step 1: target is not a number.",
    "Step 2: seconds is not a number.",
  ]);
  expect(canSave({ ...r, doseG: 15, waterG: 100, steps: [] })).toBe(true);
});
