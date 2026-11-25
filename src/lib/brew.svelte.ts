/**
 * The brew: everything the screen shows, combining the pure modules in `src/lib/`.
 * Fed by `onReading` / `onStatus` (from `scale.ts` in the app, directly in tests).
 * A disconnect never resets anything (BRW-7).
 */
import { shouldAutoStart } from "./autostart";
import { flowRate, FLOW_WINDOW_MS, type Sample } from "./flow";
import { progress, targetWater } from "./ratio";
import { load, save, type Settings } from "./settings";
import { net } from "./tare";
import { elapsedMs, idle, reset, start, stop, type Timer } from "./timer";
import type { ReadingEvent } from "./types/ReadingEvent";
import type { Status } from "./types/Status";

/** One point of the flow graph: time into the brew and flow at that moment. */
export type GraphPoint = { elapsedMs: number; flow: number };

/** 20 minutes of readings at about 5 per second. */
const GRAPH_MAX_POINTS = 6000;

export class Brew {
  status = $state<Status>({ state: "scanning" });
  rawG = $state<number | null>(null);
  offset = $state(0);
  timer = $state<Timer>(idle);
  elapsedMs = $state(0);
  flow = $state<number | null>(null);
  graph = $state<GraphPoint[]>([]);
  settings = $state<Settings>();

  connected = $derived(this.status.state === "connected");
  netG = $derived(this.rawG === null ? null : net(this.rawG, this.offset));
  target = $derived(targetWater(this.settings!.dose, this.settings!.ratio));
  progress = $derived(this.netG === null ? null : progress(this.netG, this.target));

  #recent: Sample[] = [];
  #storage: Storage | null;
  #now: () => number;

  constructor(storage: Storage | null, now: () => number) {
    this.#storage = storage;
    this.#now = now;
    this.settings = load(storage);
  }

  onStatus(s: Status) {
    this.status = s;
  }

  onReading(e: ReadingEvent) {
    // One clock for timer and flow: arrival time on the frontend clock.
    const t = this.#now();
    const { weight_g, trend } = e.reading;
    this.rawG = weight_g;
    const g = net(weight_g, this.offset);

    if (shouldAutoStart(this.settings!.autoStart, this.timer, g, trend)) {
      this.timer = start(this.timer, t);
    }

    this.#recent.push({ t, g });
    this.#recent = this.#recent.filter((s) => s.t > t - FLOW_WINDOW_MS);
    this.flow = flowRate(this.#recent, t);
    this.elapsedMs = elapsedMs(this.timer, t);

    if (this.timer.running && this.flow !== null) {
      this.graph.push({ elapsedMs: this.elapsedMs, flow: this.flow });
      if (this.graph.length > GRAPH_MAX_POINTS) this.graph.splice(0, this.graph.length - GRAPH_MAX_POINTS);
    }
  }

  /** Refreshes the clock and lets the flow fade out when readings stop. */
  tick() {
    const t = this.#now();
    this.elapsedMs = elapsedMs(this.timer, t);
    this.flow = flowRate(this.#recent, t);
  }

  tare() {
    if (this.rawG === null) return;
    this.offset = this.rawG;
    this.#recent = []; // the jump in net weight is not a flow
    this.flow = null;
  }

  clearTare() {
    this.offset = 0;
    this.#recent = [];
    this.flow = null;
  }

  startStop() {
    const t = this.#now();
    this.timer = this.timer.running ? stop(this.timer, t) : start(this.timer, t);
    this.elapsedMs = elapsedMs(this.timer, t);
  }

  reset() {
    this.timer = reset();
    this.elapsedMs = 0;
    this.graph = [];
  }

  setDose(dose: number | null) {
    this.#update({ dose });
  }

  setRatio(ratio: number | null) {
    this.#update({ ratio });
  }

  setAutoStart(autoStart: boolean) {
    this.#update({ autoStart });
  }

  #update(change: Partial<Settings>) {
    this.settings = { ...this.settings!, ...change };
    save(this.#storage, this.settings);
  }
}

export const createBrew = (storage: Storage | null, now: () => number = () => performance.now()) =>
  new Brew(storage, now);
