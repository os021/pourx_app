/// <reference types="node" />
/**
 * Test-only: reads a capture from docs/protocol and decodes its weight notifications the way
 * src-tauri/src/protocol.rs does (LG-1, LG-2), so frontend tests can replay real brews.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Guide } from "../src/lib/types/Guide";
import type { GuideStep } from "../src/lib/types/GuideStep";
import type { Pace } from "../src/lib/types/Pace";
import type { Trend } from "../src/lib/types/Trend";

export type CaptureReading = { weightG: number; trend: Trend; guide: Guide | null };

const STEPS: Record<number, GuideStep> = { 0x0: "ready", 0x9: "pour", 0x2: "wait", 0x4: "done" };
const PACES: Record<number, Pace> = { 0x0: "ok", 0x1: "faster", 0x2: "slower" };
const TRENDS: Record<number, Trend> = { 0x0: "steady", 0x1: "rising", 0x2: "falling" };

export function loadCapture(name: string): CaptureReading[] {
  const path = fileURLToPath(new URL(`../docs/protocol/${name}`, import.meta.url));
  return readFileSync(path, "utf8")
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter((parts) => parts[1] === "c3" && parts.length === 10)
    .map((parts) => {
      const b = parts.slice(2).map((h) => parseInt(h, 16));
      let tenths = b[5] | (b[6] << 8) | (b[7] << 16);
      if (tenths & 0x800000) tenths -= 0x1000000;
      return {
        weightG: tenths / 10,
        trend: TRENDS[b[1] >> 4] ?? "unknown",
        guide:
          b[0] === 0xff
            ? null
            : {
                stage: b[0] >> 4,
                step: STEPS[b[0] & 0x0f] ?? "unknown",
                timer_ms: (b[2] | (b[3] << 8) | (b[4] << 16)) * 100,
                pace: PACES[b[1] & 0x0f] ?? "unknown",
              },
      };
    });
}

export const COMPLETE = "capture-2026-11-26-lgm-balanced-complete.txt";
export const STOPPED_IN_STAGE_3 = "capture-2026-11-26-lgm-balanced.txt";
export const STOPPED_IN_STAGE_2 = "capture-2026-11-25-lgm-bloom.txt";
