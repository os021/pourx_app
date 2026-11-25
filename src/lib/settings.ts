/** Settings remembered between launches (BRW-6). Storage failures fall back to defaults. */
export type Settings = { dose: number | null; ratio: number | null; autoStart: boolean };

export const DEFAULTS: Settings = { dose: 15, ratio: 16, autoStart: true };

const KEY = "pourx.settings";

const amount = (v: unknown, fallback: number | null): number | null =>
  v === null || (typeof v === "number" && Number.isFinite(v) && v > 0) ? (v as number | null) : fallback;

export function load(storage: Storage | null): Settings {
  try {
    const raw = storage?.getItem(KEY);
    if (!raw) return { ...DEFAULTS };
    const v = JSON.parse(raw) as Record<string, unknown>;
    return {
      dose: amount(v.dose, DEFAULTS.dose),
      ratio: amount(v.ratio, DEFAULTS.ratio),
      autoStart: typeof v.autoStart === "boolean" ? v.autoStart : DEFAULTS.autoStart,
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
