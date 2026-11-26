import { expect, test } from "vitest";
import { createBrew } from "../src/lib/brew.svelte";
import type { Trend } from "../src/lib/types/Trend";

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
