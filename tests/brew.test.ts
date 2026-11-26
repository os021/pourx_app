import { expect, test } from "vitest";
import { createBrew } from "../src/lib/brew.svelte";
import { BUILT_IN, loadRecipes } from "../src/lib/recipes";
import type { Guide } from "../src/lib/types/Guide";
import type { Trend } from "../src/lib/types/Trend";
import { COMPLETE, loadCapture } from "./fixtures";

/** A brew on a fake clock, with no storage. */
function setup() {
  let clock = 0;
  const brew = createBrew(null, () => clock);
  const at = (t: number) => {
    clock = t;
  };
  const read = (t: number, weight_g: number, trend: Trend = "steady") => {
    at(t);
    brew.onReading({ t_ms: t, reading: { weight_g, trend, smart_mode: false, guide: null } });
  };
  brew.onStatus({ state: "connected" });
  return { brew, at, read };
}

test("brw_1_tare_wired", () => {
  const { brew, read } = setup();
  expect(brew.netG).toBeNull(); // no reading yet: missing, not 0
  read(0, 182.0);
  expect(brew.netG).toBe(182);
  brew.tare();
  expect(brew.netG).toBe(0);
  read(200, 200.0);
  expect(brew.netG).toBe(18);
  brew.clearTare();
  expect(brew.netG).toBe(200);
});

test("brw_4_autostart_wired", () => {
  const { brew, read } = setup();
  read(0, 0.0);
  expect(brew.timer.running).toBe(false);
  read(200, 1.5, "rising");
  expect(brew.timer.running).toBe(true);
});

test("brw_4_autostart_off", () => {
  const { brew, read } = setup();
  brew.setAutoStart(false);
  read(0, 0.0);
  read(200, 5.0, "rising");
  expect(brew.timer.running).toBe(false);
});

test("brw_2_start_stop_reset_wired", () => {
  const { brew, at } = setup();
  at(1000);
  brew.startStop();
  at(4000);
  brew.tick();
  expect(brew.elapsedMs).toBe(3000);
  brew.startStop();
  at(9000);
  brew.tick();
  expect(brew.elapsedMs).toBe(3000);
  brew.reset();
  expect(brew.elapsedMs).toBe(0);
  expect(brew.graph).toEqual([]);
});

test("brw_3_flow_wired", () => {
  const { brew, read } = setup();
  for (let t = 0; t <= 2000; t += 200) read(t, (t / 1000) * 4, t ? "rising" : "steady");
  expect(brew.flow!).toBeCloseTo(4, 1);
  expect(brew.graph.length).toBeGreaterThan(0); // timer auto-started, graph is recording
});

test("brw_5_ratio_wired", () => {
  const { brew, read } = setup();
  brew.setDose(15);
  brew.setRatio(16);
  expect(brew.target).toBe(240);
  read(0, 249.6);
  expect(brew.progress!).toBeCloseTo(1.04, 5);
  brew.setDose(null);
  expect(brew.target).toBeNull();
  expect(brew.progress).toBeNull();
});

test("brw_7_disconnect_keeps_brew", () => {
  const { brew, read, at } = setup();
  read(0, 100);
  brew.tare();
  read(200, 102, "rising"); // auto-starts
  read(400, 104, "rising");
  read(600, 106, "rising");
  read(800, 108, "rising");
  expect(brew.timer.running).toBe(true);
  const graphBefore = brew.graph.length;
  expect(graphBefore).toBeGreaterThan(0);

  brew.onStatus({ state: "disconnected" });
  expect(brew.connected).toBe(false);
  at(5000);
  brew.tick();
  expect(brew.timer.running).toBe(true);
  expect(brew.elapsedMs).toBe(4800);
  expect(brew.rawG).toBe(108); // last weight kept for the dimmed display
  expect(brew.netG).toBe(8); // tare kept
  expect(brew.graph.length).toBe(graphBefore); // graph kept

  brew.onStatus({ state: "connected" });
  read(5200, 110, "rising");
  read(5400, 112, "rising");
  read(5600, 114, "rising");
  expect(brew.netG).toBe(14);
  expect(brew.graph.length).toBeGreaterThan(graphBefore);
});

test("brw_3_flow_not_bridged_across_gap", () => {
  const { brew, read } = setup();
  read(0, 100);
  read(200, 101);
  brew.onStatus({ state: "disconnected" });
  brew.onStatus({ state: "connected" });
  read(8000, 150); // 50 g "jump" across an 8 s gap is not a flow
  expect(brew.flow).toBeNull();
});

class MemoryStorage {
  data = new Map<string, string>();
  getItem(k: string) { return this.data.get(k) ?? null; }
  setItem(k: string, v: string) { this.data.set(k, v); }
  removeItem(k: string) { this.data.delete(k); }
  clear() { this.data.clear(); }
  key() { return null; }
  get length() { return this.data.size; }
}

const guided = (stage: number, step: Guide["step"], timer_s: number): Guide => ({
  stage,
  step,
  timer_ms: timer_s * 1000,
  pace: "ok",
});

/** Replays a capture through a brew on its own clock (0.2 s per reading). */
function replay(brew: ReturnType<typeof createBrew>, file: string, clock: { t: number }) {
  for (const r of loadCapture(file)) {
    clock.t += 200;
    brew.onReading({
      t_ms: clock.t,
      reading: { weight_g: r.weightG, trend: r.trend, smart_mode: r.guide !== null, guide: r.guide },
    });
  }
}

test("lg_7_guide_mode_starts_app_timer_at_first_pour", () => {
  const clock = { t: 0 };
  const brew = createBrew(null, () => clock.t);
  brew.onStatus({ state: "connected" });
  const all = loadCapture(COMPLETE);
  const firstPour = all.findIndex((r) => r.guide?.step === "pour");
  for (const [i, r] of all.entries()) {
    clock.t += 200;
    brew.onReading({ t_ms: clock.t, reading: { weight_g: r.weightG, trend: r.trend, smart_mode: true, guide: r.guide } });
    if (i === firstPour - 1) expect(brew.timer.running).toBe(false); // still white: not started
  }
  expect(brew.guide?.step).toBe("done");
  expect(brew.view?.title).toBe("Done");
  // Still running after the scale's done: the coffee is still dripping through.
  expect(brew.timer.running).toBe(true);
  expect(brew.shownTimerMs).toBe((all.length - 1 - firstPour) * 200); // reading i arrives at (i + 1) × 200 ms
  expect(brew.shownG).toBe(304.4);
});

test("lg_7_stop_in_guide_mode", () => {
  const clock = { t: 0 };
  const brew = createBrew(null, () => clock.t);
  replay(brew, COMPLETE, clock);
  clock.t += 30_000; // drawdown
  brew.startStop();
  expect(brew.timer.running).toBe(false);
  const total = brew.shownTimerMs;
  clock.t += 10_000;
  brew.tick();
  expect(brew.shownTimerMs).toBe(total);
});

test("lg_7_guide_autostart_off", () => {
  const clock = { t: 0 };
  const brew = createBrew(null, () => clock.t);
  brew.setAutoStart(false);
  replay(brew, COMPLETE, clock);
  expect(brew.timer.running).toBe(false);
  expect(brew.shownTimerMs).toBe(0);
});

test("lg_7_new_guide_brew_resets_timer", () => {
  const clock = { t: 0 };
  const brew = createBrew(null, () => clock.t);
  replay(brew, COMPLETE, clock);
  brew.startStop(); // stopped with time on the clock
  expect(brew.shownTimerMs).toBeGreaterThan(0);
  clock.t += 200;
  brew.onReading({ t_ms: clock.t, reading: { weight_g: 0, trend: "steady", smart_mode: true, guide: guided(0, "ready", 0) } });
  expect(brew.shownTimerMs).toBe(0);
  expect(brew.graph).toEqual([]);
  replay(brew, COMPLETE, clock); // and the next brew starts it again
  expect(brew.timer.running).toBe(true);
});

test("lg_4_learned_recipe_saved_on_done", () => {
  const storage = new MemoryStorage();
  const clock = { t: 0 };
  const brew = createBrew(storage, () => clock.t);
  brew.setRecipe("sour");
  expect(brew.settings?.recipe).toBe("sour");
  replay(brew, COMPLETE, clock);
  expect(loadRecipes(storage).sour.steps).toEqual(BUILT_IN.balanced.steps);
  expect(brew.recipes.sour.steps).toEqual(BUILT_IN.balanced.steps);
});

test("lg_7_leaving_guide_mode", () => {
  const storage = new MemoryStorage();
  const { brew, read } = (() => {
    let clock = 0;
    const brew = createBrew(storage, () => clock);
    return {
      brew,
      read: (t: number, weight_g: number, guide: Guide | null) => {
        clock = t;
        brew.onReading({ t_ms: t, reading: { weight_g, trend: "steady", smart_mode: guide !== null, guide } });
      },
    };
  })();
  brew.setRecipe("strong");
  read(0, 10, guided(0, "pour", 0));
  read(200, 45, guided(1, "wait", 0.2));
  expect(brew.view?.stage).toBe("Stage 1");
  read(400, 45, null); // scale switched back to plain mode
  expect(brew.guide).toBeNull();
  expect(brew.view).toBeNull();
  expect(loadRecipes(storage).strong.steps).toEqual([]);
});

test("lg_7_disconnect_keeps_guide", () => {
  const { brew, read } = setup();
  brew.onReading({ t_ms: 0, reading: { weight_g: 12, trend: "rising", smart_mode: true, guide: guided(0, "pour", 1) } });
  brew.onStatus({ state: "disconnected" });
  expect(brew.guide?.step).toBe("pour");
  expect(brew.view?.title).toBe("Pour to 40 g");
  void read;
});

test("lg_4_never_overwrites_balanced", () => {
  const storage = new MemoryStorage();
  const clock = { t: 0 };
  const brew = createBrew(storage, () => clock.t); // default selection: balanced
  // The scale actually ran another recipe: same shape, other targets.
  for (const r of loadCapture(COMPLETE)) {
    clock.t += 200;
    const w = r.guide && r.guide.stage === 2 && r.guide.step !== "done" ? r.weightG - 20 : r.weightG;
    brew.onReading({ t_ms: clock.t, reading: { weight_g: w, trend: r.trend, smart_mode: true, guide: r.guide } });
  }
  expect(brew.recipes.balanced).toEqual(BUILT_IN.balanced);
  expect(loadRecipes(storage).balanced).toEqual(BUILT_IN.balanced);
});

test("lg_4_learned_once_then_kept_until_forgotten", () => {
  const storage = new MemoryStorage();
  const clock = { t: 0 };
  const brew = createBrew(storage, () => clock.t);
  brew.setRecipe("sour");
  replay(brew, COMPLETE, clock);
  const learned = structuredClone(brew.recipes.sour.steps);
  // A second, sloppier brew does not drift the learned targets.
  for (const r of loadCapture(COMPLETE)) {
    clock.t += 200;
    const w = r.guide?.step === "pour" ? r.weightG - 12 : r.weightG;
    brew.onReading({ t_ms: clock.t, reading: { weight_g: w, trend: r.trend, smart_mode: true, guide: r.guide } });
  }
  expect(brew.recipes.sour.steps).toEqual(learned);
  brew.forgetRecipe("sour");
  expect(brew.recipes.sour.steps).toEqual([]);
  expect(loadRecipes(storage).sour.steps).toEqual([]);
});

test("lg_4_disconnect_mid_brew_not_saved", () => {
  const storage = new MemoryStorage();
  const clock = { t: 0 };
  const brew = createBrew(storage, () => clock.t);
  brew.setRecipe("strong");
  const all = loadCapture(COMPLETE);
  const mid = all.findIndex((r) => r.guide?.stage === 1 && r.guide.step === "pour") + 10;
  all.forEach((r, i) => {
    if (i === mid) {
      brew.onStatus({ state: "disconnected" });
      brew.onStatus({ state: "connected" });
    }
    clock.t += 200;
    brew.onReading({ t_ms: clock.t, reading: { weight_g: r.weightG, trend: r.trend, smart_mode: true, guide: r.guide } });
  });
  expect(loadRecipes(storage).strong.steps).toEqual([]);
});

test("lg_6_join_mid_wait_shows_plain_wait", () => {
  const { brew } = setup();
  brew.onReading({ t_ms: 0, reading: { weight_g: 51.5, trend: "steady", smart_mode: true, guide: guided(1, "wait", 12) } });
  expect(brew.view?.title).toBe("Wait"); // the start of the wait was not seen
  brew.onReading({ t_ms: 200, reading: { weight_g: 51.5, trend: "steady", smart_mode: true, guide: guided(1, "pour", 30.4) } });
  brew.onReading({ t_ms: 400, reading: { weight_g: 180.3, trend: "rising", smart_mode: true, guide: guided(2, "wait", 40) } });
  brew.onReading({ t_ms: 600, reading: { weight_g: 182, trend: "steady", smart_mode: true, guide: guided(2, "wait", 42) } });
  expect(brew.view?.title).toBe("Wait 0:03");
});
