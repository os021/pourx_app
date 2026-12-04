/** The owner's own recipes (RCP-1..5): model, template, validation, stages, storage. Pure. */
import type { RecipeName } from "./recipes";
import type { Stage } from "./types/Stage";

export type UserStep =
  | { kind: "pour"; targetG: number; seconds: number }
  | { kind: "wait"; seconds: number }
  | { kind: "stir"; seconds: number };
export type UserRecipe = { id: string; name: string; doseG: number; waterG: number; steps: UserStep[] };
export type KnownIds = Record<string, { name: string; steps: UserStep[] }>;

const RECIPES_KEY = "pourx.userRecipes";
const KNOWN_KEY = "pourx.knownIds";

const round5 = (x: number): number => Math.round(x / 5) * 5;
const pour = (targetG: number, seconds: number): UserStep => ({ kind: "pour", targetG, seconds });
const wait = (seconds: number): UserStep => ({ kind: "wait", seconds });

/** RCP-3: the template scaled to the dose and water. */
export function template(doseG: number, waterG: number, id: string): UserRecipe {
  return {
    id,
    name: `${doseG} g → ${waterG} g`,
    doseG,
    waterG,
    steps: [
      pour(round5(2 * doseG), 10),
      wait(30),
      pour(round5(0.6 * waterG), 40),
      wait(5),
      pour(waterG, 30),
    ],
  };
}

/** Website values of the factory recipes (20 g → 300 g), `protocol/commands.md`. */
export const FACTORY_TEMPLATES: Record<RecipeName, UserStep[]> = {
  balanced: [pour(40, 10), wait(30), pour(180, 45), wait(5), pour(300, 20)],
  strong: [
    pour(40, 10), wait(30), pour(120, 15), wait(10), pour(180, 10),
    wait(10), pour(240, 10), wait(15), pour(300, 10),
  ],
  sour: [
    pour(40, 10), wait(30), pour(70, 5), wait(5), pour(100, 5), wait(10), pour(130, 5),
    wait(10), pour(170, 10), wait(10), pour(210, 10), wait(10), pour(300, 20),
  ],
};

const isTenth = (x: number): boolean => Math.abs(x * 10 - Math.round(x * 10)) < 1e-9;

/** RCP-2: one short message per problem; empty means valid. */
export function validate(r: UserRecipe): string[] {
  const out: string[] = [];
  if (r.name.trim() === "") out.push("Give the recipe a name.");
  if (!(r.doseG > 0)) out.push("Dose must be more than 0 g.");
  if (!(r.waterG > 0)) out.push("Water must be more than 0 g.");
  const n = r.steps.length;
  if (n < 1) out.push("Add at least one step.");
  if (n > 15) out.push("At most 15 steps.");
  r.steps.forEach((s, i) => {
    const label = `Step ${i + 1}`;
    if (!Number.isInteger(s.seconds) || s.seconds < 1 || s.seconds > 600) {
      out.push(`${label}: duration must be a whole number of seconds from 1 to 600.`);
    }
    if (i % 2 === 0 && s.kind !== "pour") out.push(`${label}: must be a pour.`);
    if (i % 2 === 1 && s.kind === "pour") out.push(`${label}: must be a wait or stir between pours.`);
    if (s.kind === "pour" && (!isTenth(s.targetG) || s.targetG > 2000 || s.targetG <= 0)) {
      out.push(`${label}: target must be a multiple of 0.1 g, up to 2000 g.`);
    }
  });
  if (n > 0 && r.steps[n - 1].kind !== "pour") out.push("The last step must be a pour.");
  const targets = r.steps.flatMap((s) => (s.kind === "pour" ? [s.targetG] : []));
  if (targets.some((t, i) => i > 0 && t <= targets[i - 1])) out.push("Pour targets must keep increasing.");
  if (targets.length > 0 && Math.abs(targets[targets.length - 1] - r.waterG) > 1e-9) {
    out.push("The last pour must reach the total water.");
  }
  return out;
}

/** RCP-4: start stage, then cumulative time and poured weight per step. */
export function toStages(r: UserRecipe): Stage[] {
  const out: Stage[] = [{ kind: "start", time_s: 0, weight_g: 0 }];
  let t = 0;
  let w = 0;
  for (const s of r.steps) {
    t += s.seconds;
    if (s.kind === "pour") w = s.targetG;
    out.push({ kind: s.kind, time_s: t, weight_g: w });
  }
  return out;
}

export const ratioOf = (r: UserRecipe): number | null => (r.doseG > 0 && r.waterG > 0 ? r.waterG / r.doseG : null);

export const totalSeconds = (r: UserRecipe): number => r.steps.reduce((sum, s) => sum + s.seconds, 0);

/** A random 16-byte id as 32 lowercase hex digits. */
export function newId(random: (a: Uint8Array<ArrayBuffer>) => Uint8Array<ArrayBuffer> = (a) => crypto.getRandomValues(a)): string {
  return Array.from(random(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** RCP-5: a new id exactly when the steps changed. */
export function withEdits(saved: UserRecipe, edited: UserRecipe, makeId: () => string): UserRecipe {
  const same = JSON.stringify(saved.steps) === JSON.stringify(edited.steps);
  return { ...edited, id: same ? saved.id : makeId() };
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

const isStep = (v: unknown): v is UserStep => {
  if (typeof v !== "object" || v === null) return false;
  const s = v as Record<string, unknown>;
  if (s.kind === "pour") return isNum(s.targetG) && isNum(s.seconds);
  return (s.kind === "wait" || s.kind === "stir") && isNum(s.seconds);
};

const isRecipe = (v: unknown): v is UserRecipe => {
  if (typeof v !== "object" || v === null) return false;
  const r = v as Record<string, unknown>;
  return (
    typeof r.id === "string" && typeof r.name === "string" && isNum(r.doseG) && isNum(r.waterG) &&
    Array.isArray(r.steps) && r.steps.every(isStep)
  );
};

/** RCP-1: unreadable entries are dropped one by one; a throwing storage gives `[]`. */
export function loadUserRecipes(storage: Storage | null): UserRecipe[] {
  try {
    const raw = storage?.getItem(RECIPES_KEY);
    if (!raw) return [];
    const list: unknown = JSON.parse(raw);
    return Array.isArray(list) ? list.filter(isRecipe) : [];
  } catch {
    return [];
  }
}

export function saveUserRecipes(storage: Storage | null, list: UserRecipe[]): void {
  try {
    storage?.setItem(RECIPES_KEY, JSON.stringify(list));
  } catch {
    // Storage full or blocked: the recipes are just not remembered.
  }
}

export function loadKnownIds(storage: Storage | null): KnownIds {
  try {
    const raw = storage?.getItem(KNOWN_KEY);
    if (!raw) return {};
    const v: unknown = JSON.parse(raw);
    if (typeof v !== "object" || v === null || Array.isArray(v)) return {};
    const out: KnownIds = {};
    for (const [id, e] of Object.entries(v)) {
      const k = e as { name?: unknown; steps?: unknown } | null;
      if (k && typeof k.name === "string" && Array.isArray(k.steps) && k.steps.every(isStep)) {
        out[id] = { name: k.name, steps: k.steps };
      }
    }
    return out;
  } catch {
    return {};
  }
}

/** Remembers id → recipe (RCP-5) and returns the new map; storage failures are ignored. */
export function rememberId(storage: Storage | null, known: KnownIds, r: UserRecipe): KnownIds {
  const next = { ...known, [r.id]: { name: r.name, steps: r.steps } };
  try {
    storage?.setItem(KNOWN_KEY, JSON.stringify(next));
  } catch {
    // Blocked storage: the id is just not remembered.
  }
  return next;
}
