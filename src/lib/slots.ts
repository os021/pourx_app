/** What the scale's three recipe slots hold and which one is running (RCP-9, RCP-10). Pure. */
import type { Recipe, RecipeName, Step } from "./recipes";
import { FACTORY_TEMPLATES, type KnownIds, type UserRecipe, type UserStep } from "./userRecipes";

export type Slot = 1 | 2 | 3;

export const FACTORY_IDS: Record<string, RecipeName> = {
  ["02" + "0".repeat(30)]: "strong",
  ["01" + "0".repeat(30)]: "balanced",
  ["03" + "0".repeat(30)]: "sour",
};

export type SlotContent =
  | { kind: "unread" }
  | { kind: "user"; id: string; name: string; steps: UserStep[]; current: boolean }
  | { kind: "factory"; name: RecipeName }
  | { kind: "other" };

export function slotContent(id: string | null, known: KnownIds, current: UserRecipe[]): SlotContent {
  if (id === null) return { kind: "unread" };
  if (Object.hasOwn(FACTORY_IDS, id)) return { kind: "factory", name: FACTORY_IDS[id] };
  const cur = current.find((r) => r.id === id);
  if (cur) return { kind: "user", id, name: cur.name, steps: cur.steps, current: true };
  if (Object.hasOwn(known, id)) return { kind: "user", id, name: known[id].name, steps: known[id].steps, current: false };
  return { kind: "other" };
}

const FACTORY_LABELS: Record<RecipeName, string> = { strong: "Strong", balanced: "Balanced", sour: "Sour" };

export function slotLabel(c: SlotContent): string {
  switch (c.kind) {
    case "unread":
      return "–";
    case "user":
      return c.current ? c.name : `${c.name} (old version)`;
    case "factory":
      return FACTORY_LABELS[c.name];
    default:
      return "Unknown recipe";
  }
}

/** RCP-9: the phone's slot if Brew was pressed at most 10 minutes ago, else the one the owner picked. */
export function assumedSlot(phoneSlot: Slot, brewPressedAtMs: number | null, nowMs: number, picked: Slot): Slot {
  return brewPressedAtMs !== null && nowMs - brewPressedAtMs <= 600_000 ? phoneSlot : picked;
}

function firstPour(c: SlotContent, factory: Record<RecipeName, Recipe>): number | null {
  if (c.kind === "user") {
    const p = c.steps.find((s) => s.kind === "pour");
    return p?.kind === "pour" ? p.targetG : null;
  }
  if (c.kind === "factory") {
    const known = factory[c.name].steps.find((s) => s.kind === "pour");
    if (known?.kind === "pour" && known.targetG !== null) return known.targetG;
    const t = FACTORY_TEMPLATES[c.name].find((s) => s.kind === "pour");
    return t?.kind === "pour" ? t.targetG : null;
  }
  return null;
}

const FACTORY_BY_SLOT: Record<Slot, RecipeName> = { 1: "strong", 2: "balanced", 3: "sour" };

/**
 * LG-3: while a slot is unread (the read failed), it is taken to hold its factory recipe
 * (1 Strong, 2 Balanced, 3 Sour), as before slots were read.
 */
export const withFactoryFallback = (c: SlotContent, slot: Slot): SlotContent =>
  c.kind === "unread" ? { kind: "factory", name: FACTORY_BY_SLOT[slot] } : c;

/**
 * RCP-9: the slot's first pour target when it is known exactly (the owner's recipe, or a
 * factory recipe built in or learned); website templates do not count. Else null.
 */
export function knownFirstPour(c: SlotContent, factory: Record<RecipeName, Recipe>): number | null {
  if (c.kind === "user") return firstPour(c, factory);
  if (c.kind !== "factory") return null;
  const p = factory[c.name].steps.find((s) => s.kind === "pour");
  return p?.kind === "pour" ? (p.targetG ?? null) : null;
}

/** RCP-10: the one slot whose first pour target T has beforeG ≤ T < afterG, else null. */
export function matchSlot(
  slots: SlotContent[],
  factory: Record<RecipeName, Recipe>,
  beforeG: number,
  afterG: number,
): Slot | null {
  const hits: Slot[] = [];
  slots.forEach((c, i) => {
    const t = firstPour(c, factory);
    if (t !== null && beforeG <= t && t < afterG) hits.push((i + 1) as Slot);
  });
  return hits.length === 1 ? hits[0] : null;
}

export function guideSteps(c: SlotContent, factory: Record<RecipeName, Recipe>): Step[] {
  if (c.kind === "user") {
    return c.steps.map((s): Step => (s.kind === "pour" ? { kind: "pour", targetG: s.targetG } : { kind: "wait", seconds: s.seconds }));
  }
  return c.kind === "factory" ? factory[c.name].steps : [];
}
