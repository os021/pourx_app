import { expect, test } from "vitest";
import { DEFAULTS, load, save, type Settings } from "../src/lib/settings";

class MemoryStorage {
  data = new Map<string, string>();
  getItem(k: string) { return this.data.get(k) ?? null; }
  setItem(k: string, v: string) { this.data.set(k, v); }
  removeItem(k: string) { this.data.delete(k); }
  clear() { this.data.clear(); }
  key() { return null; }
  get length() { return this.data.size; }
}

test("brw_6_settings", () => {
  expect(DEFAULTS).toEqual({ dose: 15, ratio: 16, autoStart: true, phoneSlot: 1, pickedSlot: 2 });
  expect(load(null)).toEqual(DEFAULTS);

  const s = new MemoryStorage();
  expect(load(s)).toEqual(DEFAULTS);
  const mine: Settings = { dose: 18, ratio: 15, autoStart: false, phoneSlot: 3, pickedSlot: 1 };
  save(s, mine);
  expect(load(s)).toEqual(mine);

  s.setItem("pourx.settings", "{not json");
  expect(load(s)).toEqual(DEFAULTS);

  s.setItem("pourx.settings", JSON.stringify({ dose: "x", ratio: 17, pickedSlot: 7, phoneSlot: "2" }));
  expect(load(s)).toEqual({ ...DEFAULTS, ratio: 17 });

  const throwing = { getItem: () => { throw new Error("blocked"); } } as unknown as Storage;
  expect(load(throwing)).toEqual(DEFAULTS);
  const throwingSet = { setItem: () => { throw new Error("full"); } } as unknown as Storage;
  expect(() => save(throwingSet, mine)).not.toThrow();
});

test("rcp_12_settings_slots", () => {
  expect(DEFAULTS.phoneSlot).toBe(1);
  expect(DEFAULTS.pickedSlot).toBe(2);
  const s = new MemoryStorage();
  // Settings saved before slots existed: the old recipe maps to its slot on the scale.
  for (const [recipe, slot] of [["strong", 1], ["balanced", 2], ["sour", 3], ["bitter", 2]] as const) {
    s.setItem("pourx.settings", JSON.stringify({ dose: 18, recipe }));
    expect(load(s)).toEqual({ ...DEFAULTS, dose: 18, pickedSlot: slot });
  }
  s.setItem("pourx.settings", JSON.stringify({ phoneSlot: 0, pickedSlot: 2.5 }));
  expect(load(s)).toEqual(DEFAULTS);
  s.setItem("pourx.settings", JSON.stringify({ phoneSlot: 3, pickedSlot: 3, recipe: "strong" }));
  expect(load(s)).toEqual({ ...DEFAULTS, phoneSlot: 3, pickedSlot: 3 });
});
