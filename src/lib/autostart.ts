import type { Trend } from "./types/Trend";
import type { Timer } from "./timer";

/** Net weight that counts as "the pour has started" (BRW-4). */
export const AUTOSTART_THRESHOLD_G = 1.0;

/** Start the timer on the first rising reading past the threshold, only from a fresh 0:00. */
export const shouldAutoStart = (armed: boolean, timer: Timer, netG: number, trend: Trend): boolean =>
  armed &&
  !timer.running &&
  timer.accumulatedMs === 0 &&
  trend === "rising" &&
  netG >= AUTOSTART_THRESHOLD_G;
