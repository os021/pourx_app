/** Brew timer (BRW-2). Pure: every function takes `now` (ms) and returns a new value. */
export type Timer = { running: boolean; startedAt: number | null; accumulatedMs: number };

export const idle: Timer = { running: false, startedAt: null, accumulatedMs: 0 };

export const start = (t: Timer, now: number): Timer =>
  t.running ? t : { running: true, startedAt: now, accumulatedMs: t.accumulatedMs };

export const stop = (t: Timer, now: number): Timer =>
  t.running ? { running: false, startedAt: null, accumulatedMs: elapsedMs(t, now) } : t;

export const reset = (): Timer => idle;

export const elapsedMs = (t: Timer, now: number): number =>
  t.accumulatedMs + (t.running && t.startedAt !== null ? Math.max(0, now - t.startedAt) : 0);
