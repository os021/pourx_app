# Light-guide mode — design

Requested by the owner on 2026-11-26 (option A, recipe choice option 1).

## Intent

In light-guide mode the scale follows its own built-in recipe (Sour / Balanced / Strong), and
the app's separate dose × ratio target (e.g. 240 g) contradicted the lights. When the scale is
in light-guide mode, the app follows the scale instead: it says in words what the light means,
shows the scale's own timer, and shows targets that match the lights.

## Goals

- Decode the light-guide state from the notification (listen-only; nothing is written).
- Show the current stage and step: "Stage 2 of 3 — Pour to 180 g", "Wait 0:24", "Done".
- Show the scale's pace hint: "Pour faster" (blinking green), "Slow down" (pulsing green).
- The app's timer starts with the scale's first pour and runs until Stop (includes the
  drawdown after the scale's done); Start/Stop/Reset stay visible (owner's request).
- Progress toward the recipe's final target.
- Recipe selector Sour / Balanced / Strong in the app, remembered between brews.
- Balanced is pre-filled; Sour and Strong are learned by watching one brew, then remembered.

## Non-goals

- Choosing or uploading recipes on the scale (needs the unknown recipe-upload protocol).
- Detecting which recipe the scale is running (it is not reported).
- Changing plain-scale mode, which keeps today's screen.

## Anti-goals

- Writing anything to the scale.
- Showing a target that is wrong for the selected recipe. If a target is not known, say so.

## The protocol (from `docs/protocol/capture-2026-11-2*-lgm-*.txt`)

| Byte | Plain mode | Light-guide mode |
|---|---|---|
| 0 | `ff` | high nibble = stage (0-based), low nibble = step: `0` ready, `9` pour, `2` wait, `4` done; `00` = ready |
| 1 | trend | high nibble = trend (`1` rising, `2` falling, `0` steady); low nibble = pace hint (`0` ok, `1` faster / blinking, `2` slower / pulsing) |
| 2–4 | `ff ff ff` | scale brew timer, unsigned 24-bit LE, 0.1 s; starts at the first pour, freezes at done |
| 5–7 | weight | weight (the scale tares itself when the cup is placed) |

Observed Balanced: `00` ready → `09` pour until weight > 40 g → `12` wait 30 s → `19` pour until
> 180 g → `22` wait 5 s → `29` pour until > 300 g → `34` done (timer frozen). A pour step switches
on the first reading above the target (179.6 → 180.3, 180.0 → 193.9, 299.8 → 300.2).

## Design

**Rust (`protocol.rs`)** — `Reading` gains `guide: Option<Guide>`, `Some` whenever byte 0 is
not `ff`. `Guide { stage: u8, step: GuideStep, timer_ms: u32, pace: Pace }`;
`GuideStep = Ready | Pour | Wait | Done | Unknown`, `Pace = Ok | Faster | Slower | Unknown`.
`trend` now comes from the high nibble of byte 1 in both modes (fixes trend reading as
`unknown` in light-guide mode). `smart_mode` stays (= `guide.is_some()`).

**Frontend**
- `recipes.ts` (pure): `Recipe = { name, steps: Step[] }`, `Step = { kind: "pour", targetG } |
  { kind: "wait", seconds }`. Built-in Balanced. `learn(prev, curr)` turns observed switches into
  steps: a pour target is the smallest multiple of 5 g ≥ the last reading before the switch; a
  wait is the scale-timer difference rounded to the nearest second. Only a brew seen from ready
  to done with every switch in order, no unknown step and no disconnect is learned. Only
  recipes with unknown targets are learned, once (Balanced never); "Forget" undoes it. Learned
  recipes are stored per name (`pourx.recipes`).
- `guide.ts` (pure): from the current `Guide`, the raw weight and the selected recipe →
  `{ title, detail, stageOf, target, progress, waitLeftS }`. Step index = `stage * 2` for pour,
  `stage * 2 - 1` for wait (stage 0 pour is step 0). Unknown targets → "target not known yet".
- Screen: when `reading.guide` is present, the weight card shows the scale's weight and the app
  timer, and the guide panel shows the guide line; the ratio panel is replaced by the recipe selector and progress toward the recipe's
  final target; Start/Stop/Reset and auto-start stay (the app's timer starts at the scale's
  first pour and runs through the drawdown until Stop). Tare in the app is hidden (the
  scale tares itself, and the targets are on the scale's zero). Plain mode is unchanged.

## Verification

Decoder tests from the captured bytes; recipe-learning tests replaying the two Balanced
captures (must learn exactly 40 / 30 s / 180 / 5 s / 300); guide-text tests; the replay mode
gains `POURX_FAKE_SCALE=lgm` to play the full Balanced capture for a visual check.

## Left to the builder

Styling, selector control, exact wording, how the stage count is shown when not yet learned.
