/**
 * The brew: everything the screen shows, combining the pure modules in `src/lib/`.
 * Fed by `onReading` / `onStatus` (from `scale.ts` in the app, directly in tests).
 * A disconnect never resets anything (BRW-7).
 */
import { shouldAutoStart } from "./autostart";
import { flowRate, FLOW_WINDOW_MS, type Sample } from "./flow";
import { guideView } from "./guide";
import { BUILT_IN, forgetRecipe, Learner, loadRecipes, saveRecipe, type RecipeName } from "./recipes";
import { progress, targetWater } from "./ratio";
import { load, save, type Settings } from "./settings";
import { net } from "./tare";
import { elapsedMs, idle, reset, start, stop, type Timer } from "./timer";
import type { Guide } from "./types/Guide";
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
  /** The scale's light-guide state; null in plain mode (LG-7). */
  guide = $state<Guide | null>(null);
  recipes = $state(loadRecipes(null));
  /** The scale timer when the current wait began, for the countdown. */
  waitStartMs = $state<number | null>(null);

  connected = $derived(this.status.state === "connected");
  netG = $derived(this.rawG === null ? null : net(this.rawG, this.offset));
  target = $derived(targetWater(this.settings!.dose, this.settings!.ratio));
  progress = $derived(this.netG === null ? null : progress(this.netG, this.target));
  /** In light-guide mode the scale has tared itself and its targets are on its own zero. */
  shownG = $derived(this.guide ? this.rawG : this.netG);
  /** The app's timer in both modes; in light-guide mode it starts with the scale's first pour. */
  shownTimerMs = $derived(this.elapsedMs);
  view = $derived(
    this.guide && this.rawG !== null
      ? guideView(this.guide, this.rawG, this.recipes[this.settings!.recipe], this.waitStartMs)
      : null,
  );

  #learner = new Learner();
  #savedThisBrew = false;

  #recent: Sample[] = [];
  #storage: Storage | null;
  #now: () => number;

  constructor(storage: Storage | null, now: () => number) {
    this.#storage = storage;
    this.#now = now;
    this.settings = load(storage);
    this.recipes = loadRecipes(storage);
  }

  onStatus(s: Status) {
    this.status = s;
    // Readings may be missed while not connected: the current brew can no longer be learned.
    if (s.state !== "connected") this.#learner.invalidate();
  }

  onReading(e: ReadingEvent) {
    // One clock for timer and flow: arrival time on the frontend clock.
    const t = this.#now();
    const { weight_g, trend } = e.reading;
    this.rawG = weight_g;
    const g = net(weight_g, this.offset);
    this.#onGuide(e.reading.guide, weight_g, t);

    if (!this.guide && shouldAutoStart(this.settings!.autoStart, this.timer, g, trend)) {
      this.timer = start(this.timer, t);
    }

    this.#recent.push({ t, g });
    this.#recent = this.#recent.filter((s) => s.t > t - FLOW_WINDOW_MS);
    this.flow = flowRate(this.#recent, t);
    this.elapsedMs = elapsedMs(this.timer, t);

    if (this.timer.running && this.flow !== null) {
      this.graph.push({ elapsedMs: this.shownTimerMs, flow: this.flow });
      if (this.graph.length > GRAPH_MAX_POINTS) this.graph.splice(0, this.graph.length - GRAPH_MAX_POINTS);
    }
  }

  /** Tracks the light guide, learns the recipe, and saves it when the brew is done (LG-4). */
  #onGuide(guide: Guide | null, weightG: number, t: number) {
    const prev = this.guide;
    this.guide = guide;
    if (!guide) {
      if (prev) this.#learner = new Learner(); // left light-guide mode: forget the brew
      return;
    }
    if (guide.step === "ready" && prev?.step !== "ready") {
      // A new light-guide brew: start from 0:00.
      this.#savedThisBrew = false;
      this.reset();
    }
    // The app's timer starts with the scale's first pour (LG-7) and runs on after the scale's
    // done, through the drawdown, until Stop.
    const firstPour = prev?.step === "ready" && guide.step === "pour" && guide.stage === 0;
    if (firstPour && this.settings!.autoStart && !this.timer.running && this.timer.accumulatedMs === 0) {
      this.timer = start(this.timer, t);
    }
    if (guide.step === "wait" && (prev?.step !== "wait" || prev.stage !== guide.stage)) {
      // Count down only from a switch the app saw itself; otherwise just say "Wait".
      const sawStart = prev?.step === "pour" && prev.stage + 1 === guide.stage;
      this.waitStartMs = sawStart ? guide.timer_ms : null;
    }
    this.#learner.observe(guide, weightG);
    const name = this.settings!.recipe;
    // Only recipes whose targets are still unknown are learned; known ones never drift.
    if (guide.step === "done" && !this.#savedThisBrew && this.recipes[name].steps.length === 0) {
      const learned = this.#learner.result(name);
      if (learned) {
        saveRecipe(this.#storage, learned);
        this.recipes = { ...this.recipes, [learned.name]: learned };
        this.#savedThisBrew = true;
      }
    }
  }

  setRecipe(recipe: RecipeName) {
    this.#update({ recipe });
  }

  /** Forgets a learned recipe (e.g. learned under the wrong selection). */
  forgetRecipe(name: RecipeName) {
    forgetRecipe(this.#storage, name);
    this.recipes = { ...this.recipes, [name]: structuredClone(BUILT_IN[name]) };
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
