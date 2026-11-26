/**
 * The scale's light-guide recipes (LG-3, LG-4). The scale never reports which recipe runs or
 * its targets, so the app knows Balanced from captures and learns the others by watching where
 * the light switches during one complete brew.
 */
import type { Guide } from "./types/Guide";

export type RecipeName = "sour" | "balanced" | "strong";
export type Step = { kind: "pour"; targetG: number | null } | { kind: "wait"; seconds: number | null };
export type Recipe = { name: RecipeName; steps: Step[] };

export const RECIPE_NAMES: RecipeName[] = ["sour", "balanced", "strong"];

/** Balanced, from the captures of 2026-11-25/26. Sour and Strong are learned. */
export const BUILT_IN: Record<RecipeName, Recipe> = {
  sour: { name: "sour", steps: [] },
  balanced: {
    name: "balanced",
    steps: [
      { kind: "pour", targetG: 40 },
      { kind: "wait", seconds: 30 },
      { kind: "pour", targetG: 180 },
      { kind: "wait", seconds: 5 },
      { kind: "pour", targetG: 300 },
    ],
  },
  strong: { name: "strong", steps: [] },
};

/**
 * A pour step switches on the first reading above its target, so the target is the smallest
 * multiple of 5 g at or above the last reading before the switch.
 */
export const targetFrom = (lastWeightG: number): number => Math.ceil(lastWeightG / 5 - 1e-9) * 5;

/** Watches one brew and turns the light switches into recipe steps. */
export class Learner {
  #steps: Step[] = [];
  #prev: Guide | null = null;
  #lastPourG: number | null = null;
  #waitStartMs: number | null = null;
  #done = false;

  observe(guide: Guide, weightG: number): void {
    const prev = this.#prev;
    this.#prev = guide;
    if (guide.step === "ready") {
      this.#reset();
      return;
    }
    const switched = prev !== null && (prev.step !== guide.step || prev.stage !== guide.stage);
    if (switched) {
      if (prev.step === "pour" && (guide.step === "wait" || guide.step === "done")) {
        this.#steps.push({
          kind: "pour",
          targetG: this.#lastPourG === null ? null : targetFrom(this.#lastPourG),
        });
        this.#waitStartMs = guide.timer_ms;
      } else if (prev.step === "wait" && guide.step === "pour" && this.#waitStartMs !== null) {
        this.#steps.push({ kind: "wait", seconds: Math.round((guide.timer_ms - this.#waitStartMs) / 1000) });
      }
      if (guide.step === "done") this.#done = true;
    }
    if (guide.step === "pour") this.#lastPourG = weightG;
  }

  /** The learned recipe, only once the brew reached done. */
  result(name: RecipeName): Recipe | null {
    return this.#done ? { name, steps: this.#steps.map((s) => ({ ...s })) } : null;
  }

  #reset() {
    this.#steps = [];
    this.#lastPourG = null;
    this.#waitStartMs = null;
    this.#done = false;
  }
}

const KEY = "pourx.recipes";

const isAmount = (v: unknown): boolean => v === null || (typeof v === "number" && Number.isFinite(v) && v > 0);

const isStep = (v: unknown): v is Step => {
  if (typeof v !== "object" || v === null) return false;
  const s = v as Record<string, unknown>;
  return (s.kind === "pour" && isAmount(s.targetG)) || (s.kind === "wait" && isAmount(s.seconds));
};

/** Built-ins, overridden by learned recipes; anything unreadable falls back to the built-ins. */
export function loadRecipes(storage: Storage | null): Record<RecipeName, Recipe> {
  const out = structuredClone(BUILT_IN);
  try {
    const raw = storage?.getItem(KEY);
    if (!raw) return out;
    const stored = JSON.parse(raw) as Record<string, unknown>;
    for (const name of RECIPE_NAMES) {
      const r = stored[name] as { steps?: unknown } | undefined;
      if (r && Array.isArray(r.steps) && r.steps.every(isStep)) out[name] = { name, steps: r.steps };
    }
    return out;
  } catch {
    return structuredClone(BUILT_IN);
  }
}

/** Stores a learned recipe by name. Storage failures are ignored. */
export function saveRecipe(storage: Storage | null, recipe: Recipe): void {
  try {
    const all = loadRecipes(storage);
    all[recipe.name] = recipe;
    storage?.setItem(KEY, JSON.stringify(all));
  } catch {
    // Storage full or blocked: the recipe is just not remembered.
  }
}
