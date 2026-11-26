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

/** True if `next` is the switch the scale makes after `prev` (ready→pour 0, pour s→wait/done s+1, wait s→pour s). */
function isNextStep(prev: Guide, next: Guide): boolean {
  switch (prev.step) {
    case "ready":
      return next.step === "pour" && next.stage === 0;
    case "pour":
      return (next.step === "wait" || next.step === "done") && next.stage === prev.stage + 1;
    case "wait":
      return next.step === "pour" && next.stage === prev.stage;
    default:
      return false;
  }
}

/**
 * Watches one brew and turns the light switches into recipe steps. A result is only given for a
 * brew seen from ready to done with every switch in order, no unknown step, and no
 * `invalidate()` (disconnect) in between — a partial observation must never become a recipe.
 */
export class Learner {
  #steps: Step[] = [];
  #prev: Guide | null = null;
  #lastPourG: number | null = null;
  #waitStartMs: number | null = null;
  #valid = false;
  #doneStage: number | null = null;

  observe(guide: Guide, weightG: number): void {
    const prev = this.#prev;
    this.#prev = guide;
    if (guide.step === "ready") {
      this.#reset();
      this.#valid = true;
      return;
    }
    if (prev === null || guide.step === "unknown") this.#valid = false;
    const switched = prev !== null && (prev.step !== guide.step || prev.stage !== guide.stage);
    if (switched) {
      if (!isNextStep(prev, guide)) this.#valid = false;
      if (prev.step === "pour" && (guide.step === "wait" || guide.step === "done")) {
        this.#steps.push({
          kind: "pour",
          targetG: this.#lastPourG === null ? null : targetFrom(this.#lastPourG),
        });
        this.#waitStartMs = guide.timer_ms;
      } else if (prev.step === "wait" && guide.step === "pour" && this.#waitStartMs !== null) {
        this.#steps.push({ kind: "wait", seconds: Math.round((guide.timer_ms - this.#waitStartMs) / 1000) });
      }
      if (guide.step === "pour") this.#lastPourG = null;
      if (guide.step === "done") this.#doneStage = guide.stage;
    }
    if (guide.step === "pour") this.#lastPourG = weightG;
  }

  /** Something was missed (e.g. the scale disconnected): this brew must not be learned. */
  invalidate(): void {
    this.#valid = false;
  }

  /** The learned recipe, only for a complete, consistent observation. */
  result(name: RecipeName): Recipe | null {
    const complete =
      this.#valid &&
      this.#doneStage !== null &&
      this.#steps.length === 2 * this.#doneStage - 1 &&
      this.#steps.every((s) => (s.kind === "pour" ? s.targetG !== null : s.seconds !== null));
    return complete ? { name, steps: this.#steps.map((s) => ({ ...s })) } : null;
  }

  #reset() {
    this.#steps = [];
    this.#lastPourG = null;
    this.#waitStartMs = null;
    this.#doneStage = null;
  }
}

const KEY = "pourx.recipes";

const isAmount = (v: unknown): boolean => v === null || (typeof v === "number" && Number.isFinite(v) && v > 0);

const isStep = (v: unknown): v is Step => {
  if (typeof v !== "object" || v === null) return false;
  const s = v as Record<string, unknown>;
  return (s.kind === "pour" && isAmount(s.targetG)) || (s.kind === "wait" && isAmount(s.seconds));
};

/** Recipes the app learns; Balanced is known and never overwritten. */
const LEARNABLE: RecipeName[] = RECIPE_NAMES.filter((n) => BUILT_IN[n].steps.length === 0);

/** Built-ins plus learned recipes; anything unreadable falls back to the built-ins. */
export function loadRecipes(storage: Storage | null): Record<RecipeName, Recipe> {
  const out = structuredClone(BUILT_IN);
  try {
    const raw = storage?.getItem(KEY);
    if (!raw) return out;
    const stored = JSON.parse(raw) as Record<string, unknown>;
    for (const name of LEARNABLE) {
      const r = stored[name] as { steps?: unknown } | undefined;
      if (r && Array.isArray(r.steps) && r.steps.every(isStep)) out[name] = { name, steps: r.steps };
    }
    return out;
  } catch {
    return structuredClone(BUILT_IN);
  }
}

/** Only the learned recipes, as stored. */
function stored(storage: Storage | null): Partial<Record<RecipeName, Recipe>> {
  const all = loadRecipes(storage);
  return Object.fromEntries(LEARNABLE.filter((n) => all[n].steps.length > 0).map((n) => [n, all[n]]));
}

/** Stores a learned recipe. Built-in recipes are never stored. Storage failures are ignored. */
export function saveRecipe(storage: Storage | null, recipe: Recipe): void {
  if (!LEARNABLE.includes(recipe.name)) return;
  try {
    storage?.setItem(KEY, JSON.stringify({ ...stored(storage), [recipe.name]: recipe }));
  } catch {
    // Storage full or blocked: the recipe is just not remembered.
  }
}

/** Forgets a learned recipe, so the next complete brew learns it again. */
export function forgetRecipe(storage: Storage | null, name: RecipeName): void {
  try {
    const rest = stored(storage);
    delete rest[name];
    storage?.setItem(KEY, JSON.stringify(rest));
  } catch {
    // Storage blocked: nothing to forget.
  }
}
