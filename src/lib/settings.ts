/** Settings remembered between launches (BRW-6, RCP-12). Storage failures fall back to defaults. */
import type { Slot } from "./slots";

export type Settings = {
  dose: number | null;
  ratio: number | null;
  autoStart: boolean;
  /** The slot Brew sends recipes to (RCP-12). */
  phoneSlot: Slot;
  /** The slot picked in the guide panel: the recipe assumed without a recent Brew (RCP-9). */
  pickedSlot: Slot;
};

export const DEFAULTS: Settings = { dose: 15, ratio: 16, autoStart: true, phoneSlot: 1, pickedSlot: 2 };

const KEY = "pourx.settings";

/** Before slots, the selected factory recipe was stored; each maps to its slot on the scale. */
const OLD_RECIPE_SLOT: Record<string, Slot> = { strong: 1, balanced: 2, sour: 3 };

const amount = (v: unknown, fallback: number | null): number | null =>
  v === null || (typeof v === "number" && Number.isFinite(v) && v > 0) ? (v as number | null) : fallback;

const isSlot = (v: unknown): v is Slot => v === 1 || v === 2 || v === 3;

export function load(storage: Storage | null): Settings {
  try {
    const raw = storage?.getItem(KEY);
    if (!raw) return { ...DEFAULTS };
    const v = JSON.parse(raw) as Record<string, unknown>;
    const old = typeof v.recipe === "string" && Object.hasOwn(OLD_RECIPE_SLOT, v.recipe) ? OLD_RECIPE_SLOT[v.recipe] : null;
    return {
      dose: amount(v.dose, DEFAULTS.dose),
      ratio: amount(v.ratio, DEFAULTS.ratio),
      autoStart: typeof v.autoStart === "boolean" ? v.autoStart : DEFAULTS.autoStart,
      phoneSlot: isSlot(v.phoneSlot) ? v.phoneSlot : DEFAULTS.phoneSlot,
      pickedSlot: isSlot(v.pickedSlot) ? v.pickedSlot : (old ?? DEFAULTS.pickedSlot),
    };
  } catch {
    return { ...DEFAULTS };
  }
}

export function save(storage: Storage | null, s: Settings): void {
  try {
    storage?.setItem(KEY, JSON.stringify(s));
  } catch {
    // Storage full or blocked: the settings just are not remembered.
  }
}
