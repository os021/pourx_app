/** Step-list edits for the recipe editor. Pure; `validate` judges the result. */
import type { UserRecipe, UserStep } from "./userRecipes";

const lastTarget = (steps: UserStep[]): number => {
  for (let i = steps.length - 1; i >= 0; i--) {
    const s = steps[i];
    if (s.kind === "pour") return s.targetG;
  }
  return 0;
};

/** Appends a pour 50 g above the last target, or a pause; both 10 s. */
export function addStep(steps: UserStep[], kind: "pour" | "wait"): UserStep[] {
  const s: UserStep = kind === "pour" ? { kind, targetG: lastTarget(steps) + 50, seconds: 10 } : { kind, seconds: 10 };
  return [...steps, s];
}

export const removeStep = (steps: UserStep[], i: number): UserStep[] => steps.filter((_, j) => j !== i);

/** Moves step `i` by `by` places; out of range changes nothing. */
export function moveStep(steps: UserStep[], i: number, by: -1 | 1): UserStep[] {
  const j = i + by;
  if (i < 0 || i >= steps.length || j < 0 || j >= steps.length) return steps;
  const out = [...steps];
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

/** Changes a step's kind, keeping its seconds; a new pour starts at the previous pour target + 50 g. */
export function setKind(steps: UserStep[], i: number, kind: UserStep["kind"]): UserStep[] {
  const old = steps[i];
  if (!old || old.kind === kind) return steps;
  const next: UserStep =
    kind === "pour"
      ? { kind, targetG: lastTarget(steps.slice(0, i)) + 50, seconds: old.seconds }
      : { kind, seconds: old.seconds };
  return steps.map((s, j) => (j === i ? next : s));
}

/** True when the draft is exactly what is saved (so sending it to the scale sends what is saved). */
export const sameRecipe = (a: UserRecipe | undefined, b: UserRecipe): boolean =>
  a !== undefined && JSON.stringify(a) === JSON.stringify(b);

/** The recipe `saveRecipe` stored for a draft: same id, or (steps changed) the one id that is new. */
export function savedAfter(before: UserRecipe[], after: UserRecipe[], draftId: string): UserRecipe | undefined {
  const known = new Set(before.map((r) => r.id));
  return after.find((r) => r.id === draftId) ?? after.find((r) => !known.has(r.id));
}

/** Send is allowed for a valid draft equal to the saved recipe, when the scale accepts uploads. */
export const canSend = (valid: boolean, unchanged: boolean, canUpload: boolean): boolean => valid && unchanged && canUpload;

/**
 * RCP-2: the numbers in a draft that are not finite (an empty or unreadable field), one message
 * each. Such a number would be stored as `null` and the whole recipe dropped on load.
 */
export function notFinite(r: UserRecipe): string[] {
  const out: string[] = [];
  if (!Number.isFinite(r.doseG)) out.push("Coffee (g) is not a number.");
  if (!Number.isFinite(r.waterG)) out.push("Water (g) is not a number.");
  r.steps.forEach((s, i) => {
    if (s.kind === "pour" && !Number.isFinite(s.targetG)) out.push(`Step ${i + 1}: target is not a number.`);
    if (!Number.isFinite(s.seconds)) out.push(`Step ${i + 1}: seconds is not a number.`);
  });
  return out;
}

/** RCP-2: invalid recipes can be saved (not sent), as long as every number is finite. */
export const canSave = (r: UserRecipe): boolean => notFinite(r).length === 0;
