/**
 * The brew: everything the screen shows, combining the pure modules in `src/lib/`.
 * Fed by `onReading` / `onStatus` (from `scale.ts` in the app, directly in tests).
 * A disconnect never resets anything (BRW-7).
 */
import { shouldAutoStart } from "./autostart";
import { debug } from "./debug";
import { flowRate, FLOW_WINDOW_MS, type Sample } from "./flow";
import { followTheLight, guideView } from "./guide";
import { BUILT_IN, forgetRecipe, Learner, loadRecipes, saveRecipe, type RecipeName } from "./recipes";
import { progress, targetWater } from "./ratio";
import { load, save, type Settings } from "./settings";
import {
  assumedSlot,
  guideSteps,
  knownFirstPour,
  matchSlot,
  slotContent,
  withFactoryFallback,
  type Slot,
  type SlotContent,
} from "./slots";
import { net } from "./tare";
import { elapsedMs, idle, reset, start, stop, type Timer } from "./timer";
import type { Guide } from "./types/Guide";
import type { ReadingEvent } from "./types/ReadingEvent";
import type { Stage } from "./types/Stage";
import type { Status } from "./types/Status";
import {
  loadKnownIds,
  loadUserRecipes,
  newId,
  rememberId,
  saveUserRecipes,
  toStages,
  validate,
  withEdits,
  type KnownIds,
  type UserRecipe,
} from "./userRecipes";

/** One point of the flow graph: time into the brew and flow at that moment. */
export type GraphPoint = { elapsedMs: number; flow: number };

/** The scale's recipe commands (`tauriScaleApi` in `scale.ts`); rejections carry a message. */
export type ScaleApi = {
  upload(slot: number, id: string, stages: Stage[]): Promise<void>;
  readSlots(): Promise<(string | null)[]>;
};

export type UploadState =
  | { state: "idle" }
  | { state: "sending"; slot: Slot }
  | { state: "ok"; slot: Slot }
  | { state: "failed"; slot: Slot; message: string };

/** RCP-10: a failed slot read is tried again, up to this many attempts in all, 1 s apart. */
const READ_ATTEMPTS = 3;
const READ_RETRY_MS = 1000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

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
  /** The owner's recipes (RCP-1). */
  userRecipes = $state<UserRecipe[]>([]);
  /** Every id the app gave a recipe, current or not (RCP-5). */
  knownIds = $state<KnownIds>({});
  /** The ids in the scale's slots 1–3 as last read; null = not read (RCP-10). */
  slotIds = $state<(string | null)[]>([null, null, null]);
  upload = $state<UploadState>({ state: "idle" });
  /** When Brew last sent / confirmed the phone slot's recipe (frontend clock), for RCP-9. */
  brewPressedAtMs = $state<number | null>(null);
  /**
   * The slot assumed to run: set at each ready, by a pick in the guide panel, by Brew outside a
   * brew, and by a unique match at the first switch; null until one of these (RCP-9).
   */
  #assumedSlot = $state<Slot | null>(null);
  /** RCP-9: the first switch disproved the assumption and no slot fits: no targets this brew. */
  runningUnknown = $state(false);

  connected = $derived(this.status.state === "connected");
  netG = $derived(this.rawG === null ? null : net(this.rawG, this.offset));
  target = $derived(targetWater(this.settings!.dose, this.settings!.ratio));
  progress = $derived(this.netG === null ? null : progress(this.netG, this.target));
  /** In light-guide mode the scale has tared itself and its targets are on its own zero. */
  shownG = $derived(this.guide ? this.rawG : this.netG);
  /** The app's timer in both modes; in light-guide mode it starts with the scale's first pour. */
  shownTimerMs = $derived(this.elapsedMs);
  slots = $derived<SlotContent[]>(this.slotIds.map((id) => slotContent(id, this.knownIds, this.userRecipes)));
  /** The slot whose recipe the scale is running: before any ready, the picked one (RCP-9). */
  runningSlot = $derived<Slot>(this.#assumedSlot ?? this.settings!.pickedSlot);
  /** The running slot's content; an unread slot counts as its factory recipe (LG-3). */
  runningContent = $derived<SlotContent>(withFactoryFallback(this.slots[this.runningSlot - 1], this.runningSlot));
  /** RCP-8: connected, not mid-brew (in light-guide mode only ready and done), one upload at a time. */
  canUpload = $derived(
    this.connected &&
      (this.guide === null || this.guide.step === "ready" || this.guide.step === "done") &&
      this.upload.state !== "sending",
  );
  view = $derived.by(() => {
    if (!this.guide || this.rawG === null) return null;
    if (this.runningUnknown) return followTheLight(guideView(this.guide, this.rawG, { steps: [] }, this.waitStartMs), this.guide);
    return guideView(this.guide, this.rawG, { steps: guideSteps(this.runningContent, this.recipes) }, this.waitStartMs);
  });

  #learner = new Learner();
  #learnDecided = false;

  #recent: Sample[] = [];
  #storage: Storage | null;
  #now: () => number;
  #api: ScaleApi | null;
  #delay: (ms: number) => Promise<void>;

  constructor(storage: Storage | null, now: () => number, api: ScaleApi | null, delay: (ms: number) => Promise<void>) {
    this.#storage = storage;
    this.#now = now;
    this.#api = api;
    this.#delay = delay;
    this.settings = load(storage);
    this.recipes = loadRecipes(storage);
    this.userRecipes = loadUserRecipes(storage);
    this.knownIds = loadKnownIds(storage);
  }

  onStatus(s: Status) {
    debug("status", s.state);
    this.status = s;
    // Readings may be missed while not connected: the current brew can no longer be learned.
    if (s.state !== "connected") this.#learner.invalidate();
  }

  onReading(e: ReadingEvent) {
    // One clock for timer and flow: arrival time on the frontend clock.
    const t = this.#now();
    const { weight_g, trend } = e.reading;
    const beforeG = this.rawG;
    this.rawG = weight_g;
    const g = net(weight_g, this.offset);
    this.#onGuide(e.reading.guide, beforeG, weight_g, t);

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
  #onGuide(guide: Guide | null, beforeG: number | null, weightG: number, t: number) {
    const prev = this.guide;
    this.guide = guide;
    if (prev?.step !== guide?.step || prev?.stage !== guide?.stage) {
      debug("guide", `${prev ? `${prev.step}/${prev.stage}` : "none"} -> ${guide ? `${guide.step}/${guide.stage}` : "none"}`, {
        weightG: weightG,
        t: Math.round(t),
        timer: { ...this.timer },
      });
    }
    if (!guide) {
      if (prev) this.#learner = new Learner(); // left light-guide mode: forget the brew
      return;
    }
    if (guide.step === "ready" && prev?.step !== "ready") {
      // A new light-guide brew: start from 0:00.
      this.#learnDecided = false;
      this.runningUnknown = false;
      this.reset();
      const { phoneSlot, pickedSlot } = this.settings!;
      this.#assumedSlot = assumedSlot(phoneSlot, this.brewPressedAtMs, this.#now(), pickedSlot);
    }
    // RCP-9: the first pour→wait switch tells which slot runs, if exactly one first target fits.
    if (prev?.step === "pour" && prev.stage === 0 && guide.step === "wait" && guide.stage === 1 && beforeG !== null) {
      const matched = matchSlot(this.slots, this.recipes, beforeG, weightG);
      if (matched !== null) {
        this.#assumedSlot = matched;
      } else {
        // The assumed slot's own first target disproves it: say "Follow the light" instead.
        const t = knownFirstPour(this.runningContent, this.recipes);
        if (t !== null && !(beforeG <= t && t < weightG)) this.runningUnknown = true;
      }
    }
    // The app's timer starts with the scale's first pour (LG-7) and runs on after the scale's
    // done, through the drawdown, until Stop.
    const firstPour = prev?.step === "ready" && guide.step === "pour" && guide.stage === 0;
    if (guide.step === "pour" && guide.stage === 0 && prev?.step !== "pour") {
      debug("first-pour check", {
        prevStep: prev?.step ?? null,
        firstPour,
        autoStart: this.settings!.autoStart,
        running: this.timer.running,
        accumulatedMs: this.timer.accumulatedMs,
      });
    }
    if (firstPour && this.settings!.autoStart && !this.timer.running && this.timer.accumulatedMs === 0) {
      this.timer = start(this.timer, t);
    }
    if (guide.step === "wait" && (prev?.step !== "wait" || prev.stage !== guide.stage)) {
      // Count down only from a switch the app saw itself; otherwise just say "Wait".
      const sawStart = prev?.step === "pour" && prev.stage + 1 === guide.stage;
      this.waitStartMs = sawStart ? guide.timer_ms : null;
    }
    this.#learner.observe(guide, weightG);
    // LG-4: decided once, on the brew's first done reading, for the recipe that ran. A slot
    // picked (or Brew pressed) afterwards is for the next brew and never relabels this one.
    if (guide.step === "done" && !this.#learnDecided) {
      this.#learnDecided = true;
      const running = this.runningContent;
      // Only factory recipes whose targets are still unknown are learned; known ones never drift.
      if (!this.runningUnknown && running.kind === "factory" && this.recipes[running.name].steps.length === 0) {
        const learned = this.#learner.result(running.name);
        if (learned) {
          saveRecipe(this.#storage, learned);
          this.recipes = { ...this.recipes, [learned.name]: learned };
        }
      }
    }
  }

  /** The slot picked in the guide panel (RCP-9): remembered, and from now on the running one. */
  pickSlot(pickedSlot: Slot) {
    this.#update({ pickedSlot });
    this.#assumedSlot = pickedSlot;
    this.runningUnknown = false;
  }

  /** The slot Brew sends to (RCP-12). */
  setPhoneSlot(phoneSlot: Slot) {
    this.#update({ phoneSlot });
  }

  /** Saves a new or edited recipe; changed steps give it a new id, the old one stays known (RCP-5). */
  saveRecipe(r: UserRecipe) {
    const saved = this.userRecipes.find((x) => x.id === r.id);
    if (!saved) {
      this.#setRecipes([...this.userRecipes, r]);
      return;
    }
    const next = withEdits(saved, r, () => newId());
    // A slot may still hold the old id: keep its steps so it shows "(old version)".
    this.knownIds = rememberId(this.#storage, this.knownIds, saved);
    this.knownIds = rememberId(this.#storage, this.knownIds, next);
    this.#setRecipes(this.userRecipes.map((x) => (x.id === saved.id ? next : x)));
  }

  deleteRecipe(id: string) {
    this.#setRecipes(this.userRecipes.filter((r) => r.id !== id));
  }

  /** Sends a recipe to a slot, then re-reads the slots (RCP-4, RCP-8, RCP-10). */
  async sendToSlot(id: string, slot: Slot): Promise<boolean> {
    const r = this.userRecipes.find((x) => x.id === id);
    if (!r || validate(r).length > 0 || !this.canUpload || !this.#api) return false;
    this.knownIds = rememberId(this.#storage, this.knownIds, r);
    this.upload = { state: "sending", slot };
    let ok = false;
    try {
      await this.#api.upload(slot, r.id, toStages(r));
      this.upload = { state: "ok", slot };
      ok = true;
    } catch (e) {
      this.upload = { state: "failed", slot, message: e instanceof Error ? e.message : String(e) };
    }
    await this.refreshSlots();
    return ok;
  }

  /** Brew: puts the recipe in the phone slot (unless it is already there) and remembers when (RCP-9). */
  async brewRecipe(id: string) {
    const r = this.userRecipes.find((x) => x.id === id);
    if (!r || validate(r).length > 0 || !this.canUpload || !this.#api) return;
    const slot = this.settings!.phoneSlot;
    if (this.slotIds[slot - 1] !== id && !(await this.sendToSlot(id, slot))) return;
    this.brewPressedAtMs = this.#now();
    // Already at ready (or not brewing): the scale will run the phone slot. Never mid-brew.
    const step = this.guide?.step;
    if (step !== "pour" && step !== "wait" && step !== "unknown") {
      this.#assumedSlot = slot;
      this.runningUnknown = false;
    }
  }

  /** Reads the three slot ids, up to 3 attempts 1 s apart; a failed read keeps the last ones (RCP-10). */
  async refreshSlots() {
    if (!this.#api) return;
    for (let attempt = 1; attempt <= READ_ATTEMPTS; attempt++) {
      try {
        const ids = await this.#api.readSlots();
        this.slotIds = [0, 1, 2].map((i) => (typeof ids[i] === "string" ? ids[i]!.toLowerCase() : null));
        return;
      } catch {
        // Not connected or no answer: try again; after the last attempt the list keeps what it showed.
        if (attempt < READ_ATTEMPTS) await this.#delay(READ_RETRY_MS);
      }
    }
  }

  #setRecipes(list: UserRecipe[]) {
    this.userRecipes = list;
    saveUserRecipes(this.#storage, list);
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
    debug(this.timer.running ? "stop pressed" : "start pressed", { timer: { ...this.timer } });
    this.timer = this.timer.running ? stop(this.timer, t) : start(this.timer, t);
    this.elapsedMs = elapsedMs(this.timer, t);
  }

  reset() {
    debug("timer reset", { timer: { ...this.timer } });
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

export const createBrew = (
  storage: Storage | null,
  now: () => number = () => performance.now(),
  api: ScaleApi | null = null,
  delay: (ms: number) => Promise<void> = sleep,
) => new Brew(storage, now, api, delay);
