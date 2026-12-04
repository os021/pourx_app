import { expect, test } from "vitest";
import { createBrew, type Brew, type ScaleApi } from "../src/lib/brew.svelte";
import { BUILT_IN, loadRecipes } from "../src/lib/recipes";
import { slotLabel } from "../src/lib/slots";
import type { Stage } from "../src/lib/types/Stage";
import { loadKnownIds, loadUserRecipes, template, toStages } from "../src/lib/userRecipes";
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

const STRONG_ID = "02" + "0".repeat(30);
const BALANCED_ID = "01" + "0".repeat(30);
const SOUR_ID = "03" + "0".repeat(30);

/** The scale's factory slots: 1 Strong, 2 Balanced, 3 Sour. */
function factorySlots(brew: Brew) {
  brew.slotIds = [STRONG_ID, BALANCED_ID, SOUR_ID];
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
  factorySlots(brew);
  brew.pickSlot(3);
  expect(brew.settings?.pickedSlot).toBe(3);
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
  factorySlots(brew);
  brew.pickSlot(1);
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
  factorySlots(brew);
  brew.onReading({ t_ms: 0, reading: { weight_g: 12, trend: "rising", smart_mode: true, guide: guided(0, "pour", 1) } });
  brew.onStatus({ state: "disconnected" });
  expect(brew.guide?.step).toBe("pour");
  expect(brew.view?.title).toBe("Pour to 40 g");
  void read;
});

test("lg_4_never_overwrites_balanced", () => {
  const storage = new MemoryStorage();
  const clock = { t: 0 };
  const brew = createBrew(storage, () => clock.t); // default selection: slot 2, Balanced
  factorySlots(brew);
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
  factorySlots(brew);
  brew.pickSlot(3);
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
  factorySlots(brew);
  brew.pickSlot(1);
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
  factorySlots(brew);
  brew.onReading({ t_ms: 0, reading: { weight_g: 51.5, trend: "steady", smart_mode: true, guide: guided(1, "wait", 12) } });
  expect(brew.view?.title).toBe("Wait"); // the start of the wait was not seen
  brew.onReading({ t_ms: 200, reading: { weight_g: 51.5, trend: "steady", smart_mode: true, guide: guided(1, "pour", 30.4) } });
  brew.onReading({ t_ms: 400, reading: { weight_g: 180.3, trend: "rising", smart_mode: true, guide: guided(2, "wait", 40) } });
  brew.onReading({ t_ms: 600, reading: { weight_g: 182, trend: "steady", smart_mode: true, guide: guided(2, "wait", 42) } });
  expect(brew.view?.title).toBe("Wait 0:03");
});

// ---- Recipes on the scale (docs/recipe-editor.md) ----

type Deferred = { resolve: () => void; reject: (e: unknown) => void };

/** A fake scale API: records calls; uploads wait until resolved or rejected by the test. */
function fakeApi(initial: (string | null)[] = [STRONG_ID, BALANCED_ID, SOUR_ID]) {
  const calls: ({ fn: "upload"; slot: number; id: string; stages: Stage[] } | { fn: "readSlots" })[] = [];
  const uploads: Deferred[] = [];
  const state = { slots: [...initial], readFails: false, readFailsLeft: 0 };
  const api: ScaleApi = {
    upload(slot, id, stages) {
      calls.push({ fn: "upload", slot, id, stages });
      return new Promise<void>((resolve, reject) => uploads.push({ resolve, reject }));
    },
    readSlots() {
      calls.push({ fn: "readSlots" });
      if (state.readFailsLeft > 0) {
        state.readFailsLeft--;
        return Promise.reject("No answer");
      }
      return state.readFails ? Promise.reject("Not connected") : Promise.resolve([...state.slots]);
    },
  };
  return { api, calls, uploads, state };
}

/** A connected brew with a fake API, a storage and a controllable clock. */
function scaleSetup(initial?: (string | null)[]) {
  const fake = fakeApi(initial);
  const storage = new MemoryStorage();
  const clock = { t: 0 };
  const delays: number[] = [];
  const delay = (ms: number) => {
    delays.push(ms);
    return Promise.resolve();
  };
  const brew = createBrew(storage, () => clock.t, fake.api, delay);
  brew.onStatus({ state: "connected" });
  const guide = (weight_g: number, g: Guide | null) => {
    clock.t += 200;
    brew.onReading({ t_ms: clock.t, reading: { weight_g, trend: "steady", smart_mode: g !== null, guide: g } });
  };
  return { ...fake, storage, clock, brew, guide, delays };
}

const MINE = template(15, 250, "aa".repeat(16)); // pours 30, 150, 250

test("rcp_8_can_upload", async () => {
  const { brew, guide, uploads } = scaleSetup();
  brew.saveRecipe(MINE);
  expect(brew.canUpload).toBe(true);
  brew.onStatus({ state: "disconnected" });
  expect(brew.canUpload).toBe(false);
  brew.onStatus({ state: "connected" });
  guide(0, guided(0, "ready", 0));
  expect(brew.canUpload).toBe(true);
  guide(10, guided(0, "pour", 1));
  expect(brew.canUpload).toBe(false);
  guide(41, guided(1, "wait", 5));
  expect(brew.canUpload).toBe(false);
  guide(300, guided(3, "done", 90));
  expect(brew.canUpload).toBe(true);
  const sending = brew.sendToSlot(MINE.id, 3);
  expect(brew.upload).toEqual({ state: "sending", slot: 3 });
  expect(brew.canUpload).toBe(false);
  uploads[0].resolve();
  await sending;
  expect(brew.canUpload).toBe(true);
});

test("rcp_8_no_upload_when_refused", async () => {
  const { brew, calls, guide } = scaleSetup();
  brew.saveRecipe(MINE);
  brew.saveRecipe({ ...MINE, id: "bb".repeat(16), name: "" }); // invalid
  await brew.sendToSlot("bb".repeat(16), 1);
  await brew.brewRecipe("bb".repeat(16));
  await brew.sendToSlot("cc".repeat(16), 1); // unknown id
  guide(10, guided(0, "pour", 1));
  await brew.sendToSlot(MINE.id, 1);
  await brew.brewRecipe(MINE.id);
  expect(calls).toEqual([]);
  expect(brew.upload).toEqual({ state: "idle" });
});

test("rcp_4_send_to_slot_uploads_then_rereads", async () => {
  const { brew, calls, uploads, state, storage } = scaleSetup();
  brew.saveRecipe(MINE);
  const p = brew.sendToSlot(MINE.id, 2);
  expect(calls).toEqual([{ fn: "upload", slot: 2, id: MINE.id, stages: toStages(MINE) }]);
  expect(loadKnownIds(storage)[MINE.id]).toEqual({ name: MINE.name, steps: MINE.steps });
  state.slots[1] = MINE.id;
  uploads[0].resolve();
  await p;
  expect(calls[1]).toEqual({ fn: "readSlots" });
  expect(brew.upload).toEqual({ state: "ok", slot: 2 });
  expect(brew.slotIds).toEqual([STRONG_ID, MINE.id, SOUR_ID]);
  expect(slotLabel(brew.slots[1])).toBe(MINE.name);
});

test("rcp_8_failed_upload_keeps_recipe_and_rereads", async () => {
  const { brew, calls, uploads, storage } = scaleSetup();
  brew.saveRecipe(MINE);
  await brew.refreshSlots();
  const p = brew.sendToSlot(MINE.id, 1);
  uploads[0].reject("Scale did not answer");
  await p;
  expect(brew.upload).toEqual({ state: "failed", slot: 1, message: "Scale did not answer" });
  expect(brew.userRecipes).toEqual([MINE]);
  expect(loadUserRecipes(storage)).toEqual([MINE]);
  expect(calls.at(-1)).toEqual({ fn: "readSlots" });
  expect(brew.slotIds).toEqual([STRONG_ID, BALANCED_ID, SOUR_ID]);
});

test("rcp_10_failed_read_keeps_slots", async () => {
  const { brew, state } = scaleSetup();
  expect(brew.slotIds).toEqual([null, null, null]);
  expect(brew.slots.map(slotLabel)).toEqual(["–", "–", "–"]);
  await brew.refreshSlots();
  expect(brew.slots.map(slotLabel)).toEqual(["Strong", "Balanced", "Sour"]);
  state.readFails = true;
  await brew.refreshSlots();
  expect(brew.slotIds).toEqual([STRONG_ID, BALANCED_ID, SOUR_ID]);
});

test("rcp_9_brew_recipe_uploads_to_phone_slot", async () => {
  const { brew, calls, uploads, state, clock } = scaleSetup();
  brew.setPhoneSlot(3);
  expect(brew.settings?.phoneSlot).toBe(3);
  brew.saveRecipe(MINE);
  clock.t = 5000;
  const p = brew.brewRecipe(MINE.id);
  expect(calls[0]).toEqual({ fn: "upload", slot: 3, id: MINE.id, stages: toStages(MINE) });
  state.slots[2] = MINE.id;
  uploads[0].resolve();
  await p;
  expect(brew.brewPressedAtMs).toBe(5000);
  expect(brew.slotIds[2]).toBe(MINE.id);
});

test("rcp_9_brew_recipe_skips_upload_when_slot_holds_it", async () => {
  const { brew, calls, clock } = scaleSetup([MINE.id, BALANCED_ID, SOUR_ID]);
  brew.saveRecipe(MINE);
  await brew.refreshSlots();
  calls.length = 0;
  clock.t = 7000;
  await brew.brewRecipe(MINE.id);
  expect(calls.filter((c) => c.fn === "upload")).toEqual([]);
  expect(brew.brewPressedAtMs).toBe(7000);
});

test("rcp_5_edit_new_id_old_version_in_slot", async () => {
  const { brew, uploads, state, storage } = scaleSetup();
  brew.saveRecipe(MINE);
  const p = brew.sendToSlot(MINE.id, 1);
  state.slots[0] = MINE.id;
  uploads[0].resolve();
  await p;
  // Renaming only keeps the id.
  brew.saveRecipe({ ...MINE, name: "Morning" });
  expect(brew.userRecipes.map((r) => r.id)).toEqual([MINE.id]);
  expect(slotLabel(brew.slots[0])).toBe("Morning");
  // Changing a step gives a new id; the slot still holds the old version.
  const steps = MINE.steps.map((s, i) => (i === 1 ? { kind: "wait" as const, seconds: 40 } : s));
  brew.saveRecipe({ ...MINE, name: "Morning", steps });
  const [edited] = brew.userRecipes;
  expect(edited.id).not.toBe(MINE.id);
  expect(edited.id).toMatch(/^[0-9a-f]{32}$/);
  expect(edited.steps).toEqual(steps);
  expect(slotLabel(brew.slots[0])).toBe("Morning (old version)");
  const known = loadKnownIds(storage);
  expect(known[MINE.id].steps).toEqual(MINE.steps);
  expect(known[edited.id].steps).toEqual(steps);
  expect(loadUserRecipes(storage)).toEqual([edited]);
  brew.deleteRecipe(edited.id);
  expect(brew.userRecipes).toEqual([]);
  expect(loadUserRecipes(storage)).toEqual([]);
});

test("rcp_9_replay_brew_uses_user_recipe_targets", async () => {
  const { brew, guide, clock } = scaleSetup([MINE.id, BALANCED_ID, SOUR_ID]);
  brew.saveRecipe(MINE);
  await brew.refreshSlots();
  expect(brew.runningSlot).toBe(2); // before any ready: the picked slot
  await brew.brewRecipe(MINE.id);
  clock.t += 60_000;
  guide(0, guided(0, "ready", 0));
  expect(brew.runningSlot).toBe(1);
  guide(12, guided(0, "pour", 1));
  expect(brew.view?.title).toBe("Pour to 30 g");
  expect(brew.view?.stage).toBe("Stage 1 of 3");
  guide(29.8, guided(0, "pour", 3));
  guide(30.3, guided(1, "wait", 3.2));
  expect(brew.runningSlot).toBe(1);
  expect(brew.view?.title).toBe("Wait 0:30");
  guide(30.5, guided(1, "pour", 33.2));
  expect(brew.view?.title).toBe("Pour to 150 g");
  expect(brew.view?.total).toBe(250);
});

test("rcp_9_first_switch_corrects_running_slot", async () => {
  const { brew, guide, storage } = scaleSetup([MINE.id, BALANCED_ID, SOUR_ID]);
  brew.saveRecipe(MINE);
  await brew.refreshSlots();
  brew.pickSlot(2); // no Brew pressed: the picked slot (Balanced) is assumed
  guide(0, guided(0, "ready", 0));
  expect(brew.runningSlot).toBe(2);
  guide(12, guided(0, "pour", 1));
  expect(brew.view?.title).toBe("Pour to 40 g");
  guide(29.8, guided(0, "pour", 3));
  guide(30.3, guided(1, "wait", 3.2)); // switched at 30 g: only slot 1 fits
  expect(brew.runningSlot).toBe(1);
  guide(30.5, guided(1, "pour", 33.2));
  expect(brew.view?.title).toBe("Pour to 150 g");
  guide(250.2, guided(3, "done", 90));
  expect(loadRecipes(storage)).toEqual(BUILT_IN); // a user recipe is never learned
});

test("rcp_9_brew_older_than_10_minutes_uses_picked_slot", async () => {
  const { brew, guide, clock } = scaleSetup([MINE.id, BALANCED_ID, SOUR_ID]);
  brew.saveRecipe(MINE);
  await brew.refreshSlots();
  brew.pickSlot(3);
  await brew.brewRecipe(MINE.id);
  clock.t += 600_001;
  guide(0, guided(0, "ready", 0));
  expect(brew.runningSlot).toBe(3);
});

// ---- Final review fixes ----

test("rcp_9_pick_after_ready_changes_targets", async () => {
  const { brew, guide } = scaleSetup([MINE.id, BALANCED_ID, SOUR_ID]);
  brew.saveRecipe(MINE);
  await brew.refreshSlots();
  guide(0, guided(0, "ready", 0)); // assumes the picked slot 2 (Balanced)
  expect(brew.runningSlot).toBe(2);
  brew.pickSlot(1);
  expect(brew.runningSlot).toBe(1);
  guide(5, guided(0, "pour", 1));
  expect(brew.view?.title).toBe("Pour to 30 g");
});

test("lg_4_learned_under_running_slot_after_pick", () => {
  const storage = new MemoryStorage();
  const clock = { t: 0 };
  const brew = createBrew(storage, () => clock.t);
  factorySlots(brew);
  clock.t += 200;
  brew.onReading({ t_ms: clock.t, reading: { weight_g: 0, trend: "steady", smart_mode: true, guide: guided(0, "ready", 0) } });
  brew.pickSlot(1); // the owner corrects the pick after the scale reached ready
  replay(brew, COMPLETE, clock);
  expect(loadRecipes(storage).strong.steps).toEqual(BUILT_IN.balanced.steps);
  expect(loadRecipes(storage).sour.steps).toEqual([]);
  expect(loadRecipes(storage).balanced).toEqual(BUILT_IN.balanced);
});

test("lg_4_pick_after_done_does_not_relearn_finished_brew", async () => {
  // The owner's own recipe runs in slot 1; Sour (slot 3) is not learned yet.
  const { brew, guide, storage } = scaleSetup([MINE.id, BALANCED_ID, SOUR_ID]);
  brew.saveRecipe(MINE);
  await brew.refreshSlots();
  brew.pickSlot(1);
  guide(0, guided(0, "ready", 0));
  guide(10, guided(0, "pour", 1));
  guide(29.8, guided(0, "pour", 10));
  guide(30.4, guided(1, "wait", 10));
  guide(30.4, guided(1, "wait", 40));
  guide(120, guided(1, "pour", 60));
  guide(149.8, guided(1, "pour", 80));
  guide(150.3, guided(2, "wait", 80));
  guide(150.3, guided(2, "wait", 85));
  guide(249.8, guided(2, "pour", 115));
  guide(250.2, guided(3, "done", 115));
  expect(brew.runningSlot).toBe(1);
  // Still at done, the owner picks the next recipe; the finished brew must not become Sour.
  brew.pickSlot(3);
  guide(250.2, guided(3, "done", 115));
  guide(250.2, guided(3, "done", 115));
  expect(loadRecipes(storage).sour.steps).toEqual([]);
});

test("rcp_9_brew_while_at_ready_uses_phone_slot", async () => {
  const { brew, guide, uploads, state } = scaleSetup();
  brew.saveRecipe(MINE);
  await brew.refreshSlots();
  guide(0, guided(0, "ready", 0)); // assumes the picked slot 2 (Balanced)
  expect(brew.runningSlot).toBe(2);
  const p = brew.brewRecipe(MINE.id); // phone slot 1
  state.slots[0] = MINE.id;
  uploads[0].resolve();
  await p;
  expect(brew.runningSlot).toBe(1);
  guide(12, guided(0, "pour", 1));
  expect(brew.view?.title).toBe("Pour to 30 g");
});

test("rcp_9_brew_while_slot_holds_it_at_ready_uses_phone_slot", async () => {
  const { brew, guide } = scaleSetup([MINE.id, BALANCED_ID, SOUR_ID]);
  brew.saveRecipe(MINE);
  await brew.refreshSlots();
  guide(0, guided(0, "ready", 0));
  expect(brew.runningSlot).toBe(2);
  await brew.brewRecipe(MINE.id);
  expect(brew.runningSlot).toBe(1);
});

test("rcp_8_no_upload_during_unknown_step", () => {
  const { brew, guide } = scaleSetup();
  guide(20, guided(1, "unknown", 12)); // e.g. a stir stage
  expect(brew.canUpload).toBe(false);
  guide(20, null); // plain mode allows
  expect(brew.canUpload).toBe(true);
});

test("rcp_10_read_retries_three_times_one_second_apart", async () => {
  const { brew, state, calls, delays } = scaleSetup();
  state.readFailsLeft = 2;
  await brew.refreshSlots();
  expect(calls.filter((c) => c.fn === "readSlots")).toHaveLength(3);
  expect(delays).toEqual([1000, 1000]);
  expect(brew.slotIds).toEqual([STRONG_ID, BALANCED_ID, SOUR_ID]);
});

test("rcp_10_read_gives_up_after_three_attempts", async () => {
  const { brew, state, calls, delays } = scaleSetup();
  state.readFails = true;
  await brew.refreshSlots();
  expect(calls.filter((c) => c.fn === "readSlots")).toHaveLength(3);
  expect(delays).toEqual([1000, 1000]);
  expect(brew.slotIds).toEqual([null, null, null]);
});

test("lg_3_unread_slots_fall_back_to_factory_recipes", () => {
  const { brew } = setup(); // slots never read
  brew.onReading({ t_ms: 0, reading: { weight_g: 12, trend: "rising", smart_mode: true, guide: guided(0, "pour", 1) } });
  expect(brew.view?.title).toBe("Pour to 40 g"); // slot 2 = Balanced
});

test("lg_4_unread_slots_learn_under_factory_name", () => {
  const storage = new MemoryStorage();
  const clock = { t: 0 };
  const brew = createBrew(storage, () => clock.t);
  brew.pickSlot(3);
  replay(brew, COMPLETE, clock);
  expect(loadRecipes(storage).sour.steps).toEqual(BUILT_IN.balanced.steps);
});

test("rcp_9_disproved_assumption_follows_the_light", async () => {
  const other1 = "bb".repeat(16);
  const other2 = "cc".repeat(16);
  const { brew, guide, storage, state, uploads } = scaleSetup([BALANCED_ID, other1, other2]);
  brew.setPhoneSlot(2);
  brew.saveRecipe(MINE);
  await brew.refreshSlots();
  const p = brew.brewRecipe(MINE.id); // phone slot 2 now holds MINE (first pour 30 g)
  state.slots[1] = MINE.id;
  uploads[0].resolve();
  await p;
  guide(0, guided(0, "ready", 0));
  expect(brew.runningSlot).toBe(2);
  guide(12, guided(0, "pour", 1));
  expect(brew.view?.title).toBe("Pour to 30 g");
  guide(49.8, guided(0, "pour", 4));
  guide(50.3, guided(1, "wait", 4.2)); // switched at 50 g: not 30 g, and no slot fits
  expect(brew.runningUnknown).toBe(true);
  expect(brew.view?.title).toBe("Follow the light");
  expect(brew.view?.total).toBeNull();
  guide(50.5, guided(1, "pour", 34.2));
  expect(brew.view?.title).toBe("Follow the light");
  expect(brew.view?.target).toBeNull();
  guide(300, guided(3, "done", 90));
  expect(loadRecipes(storage)).toEqual(BUILT_IN);
  guide(0, guided(0, "ready", 0)); // a new brew starts sure again
  expect(brew.runningUnknown).toBe(false);
});

test("rcp_9_disproved_assumption_other_slots_unknown", async () => {
  const { brew, guide, state, uploads } = scaleSetup([STRONG_ID, "bb".repeat(16), "cc".repeat(16)]);
  brew.saveRecipe(MINE);
  await brew.refreshSlots();
  const p = brew.brewRecipe(MINE.id); // phone slot 1 = 30 g first pour
  state.slots[0] = MINE.id;
  uploads[0].resolve();
  await p;
  guide(0, guided(0, "ready", 0));
  guide(39.8, guided(0, "pour", 4));
  guide(40.3, guided(1, "wait", 4.2));
  expect(brew.view?.title).toBe("Follow the light");
  expect(brew.view?.total).toBeNull();
});
