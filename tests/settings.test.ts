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
  expect(DEFAULTS).toEqual({ dose: 15, ratio: 16, autoStart: true, recipe: "balanced" });
  expect(load(null)).toEqual(DEFAULTS);

  const s = new MemoryStorage();
  expect(load(s)).toEqual(DEFAULTS);
  const mine: Settings = { dose: 18, ratio: 15, autoStart: false, recipe: "sour" };
  save(s, mine);
  expect(load(s)).toEqual(mine);

  s.setItem("pourx.settings", "{not json");
  expect(load(s)).toEqual(DEFAULTS);

  s.setItem("pourx.settings", JSON.stringify({ dose: "x", ratio: 17, recipe: "bitter" }));
  expect(load(s)).toEqual({ ...DEFAULTS, ratio: 17 });

  const throwing = { getItem: () => { throw new Error("blocked"); } } as unknown as Storage;
  expect(load(throwing)).toEqual(DEFAULTS);
  const throwingSet = { setItem: () => { throw new Error("full"); } } as unknown as Storage;
  expect(() => save(throwingSet, mine)).not.toThrow();
});
