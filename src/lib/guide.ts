/** What to tell the user in light-guide mode (LG-5, LG-6). Pure. */
import { formatTime } from "./format";
import type { Recipe, Step } from "./recipes";
import type { Guide } from "./types/Guide";

export type GuideView = {
  /** "Pour to 180 g", "Wait 0:24", "Done", … */
  title: string;
  /** "Pour faster" / "Slow down" while pouring, else null. */
  pace: string | null;
  /** "Stage 2 of 3", "Stage 2" (count unknown), or "" before the first and after the last. */
  stage: string;
  /** Target of the current pour step, if known. */
  target: number | null;
  /** The recipe's final pour target, if known. */
  total: number | null;
  /** Weight ÷ total, a plain number. */
  progress: number | null;
};

/** Index into `recipe.steps`: pour at stage s → 2s, wait at stage s → 2s − 1, done → past the end. */
export function stepIndex(guide: Guide, stepCount = 0): number | null {
  switch (guide.step) {
    case "pour":
      return 2 * guide.stage;
    case "wait":
      return 2 * guide.stage - 1;
    case "done":
      return stepCount;
    default:
      return null;
  }
}

const pours = (recipe: Pick<Recipe, "steps">) => recipe.steps.filter((s): s is Extract<Step, { kind: "pour" }> => s.kind === "pour");

/**
 * @param waitStartMs the scale timer when the current wait began (for the countdown), or null.
 */
export function guideView(guide: Guide, weightG: number, recipe: Pick<Recipe, "steps">, waitStartMs: number | null): GuideView {
  const idx = stepIndex(guide, recipe.steps.length);
  const step = idx === null ? undefined : recipe.steps[idx];
  const pourCount = pours(recipe).length;
  const total = pourCount > 0 ? (pours(recipe)[pourCount - 1].targetG ?? null) : null;
  const of = pourCount > 0 ? ` of ${pourCount}` : "";

  let title: string;
  let stage = "";
  let target: number | null = null;
  switch (guide.step) {
    case "ready":
      title = "Start pouring";
      break;
    case "pour":
      target = step?.kind === "pour" ? step.targetG : null;
      title = target === null ? "Pour (target not known yet)" : `Pour to ${target} g`;
      stage = `Stage ${guide.stage + 1}${of}`;
      break;
    case "wait": {
      const seconds = step?.kind === "wait" ? step.seconds : null;
      if (seconds === null || waitStartMs === null) {
        title = "Wait";
      } else {
        const leftMs = Math.max(0, seconds * 1000 - (guide.timer_ms - waitStartMs));
        title = `Wait ${formatTime(Math.ceil(leftMs / 1000) * 1000)}`;
      }
      stage = `Stage ${guide.stage}${of}`;
      break;
    }
    case "done":
      title = "Done";
      break;
    default:
      title = "Follow the light";
  }

  const pace =
    guide.step === "pour" && guide.pace === "faster"
      ? "Pour faster"
      : guide.step === "pour" && guide.pace === "slower"
        ? "Slow down"
        : null;

  return {
    title,
    pace,
    stage,
    target,
    total,
    progress: total === null ? null : Math.max(0, weightG) / total,
  };
}

/** RCP-9: the running recipe is not known: no targets, and pour / wait say "Follow the light". */
export function followTheLight(v: GuideView, guide: Guide): GuideView {
  const unsure = guide.step === "pour" || guide.step === "wait";
  return { ...v, title: unsure ? "Follow the light" : v.title, target: null, total: null, progress: null };
}
