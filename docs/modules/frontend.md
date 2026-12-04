# Frontend (`src/`)

Svelte 5 (runes) + TypeScript. Brew logic is pure TypeScript in `src/lib/`, tested by Vitest
in `tests/`; components only display and forward clicks. Types for data from Rust
(`Reading`, `Trend`, `Status`, `ReadingEvent`) are generated into `src/lib/types/` by ts-rs.

## Brew logic (`src/lib/`)

| File | Does |
|---|---|
| `tare.ts` | `net(raw, offset)` |
| `timer.ts` | `Timer`, `idle`, `start`, `stop`, `reset`, `elapsedMs` — pure, timestamp-based |
| `flow.ts` | `flowRate(samples, now)`, `FLOW_WINDOW_MS` |
| `autostart.ts` | `shouldAutoStart(armed, timer, netG, trend)`, `AUTOSTART_THRESHOLD_G` |
| `ratio.ts` | `targetWater(dose, ratio)`, `progress(netG, target)` |
| `settings.ts` | `Settings`, `DEFAULTS`, `load(storage)`, `save(storage, s)` (key `pourx.settings`) |
| `status.ts` | `statusLabel(status, seenScale)` — the status bar text |
| `format.ts` | `formatWeight`, `formatTime`, `formatFlow`, `formatPercent` (missing → "–") |
| `graph.ts` | `segments(points)` — splits the flow graph at gaps over `GAP_MS` (1 s) |
| `recipes.ts` | `Recipe`, `Step`, `BUILT_IN` (Balanced), `Learner`, `targetFrom`, `loadRecipes`, `saveRecipe` (key `pourx.recipes`) |
| `userRecipes.ts` | `UserRecipe`, `UserStep`, `template`, `FACTORY_TEMPLATES`, `validate`, `toStages`, `ratioOf`, `totalSeconds`, `newId`, `withEdits`, `load/saveUserRecipes` (key `pourx.userRecipes`), `loadKnownIds`, `rememberId` (key `pourx.knownIds`). RCP-1 model + tolerant storage; RCP-2 validation (1-15 alternating pour/pause steps, increasing targets, last = water, 1-600 s, 0.1 g multiples); RCP-3 template; RCP-4 stages; RCP-5 new id only when steps change |
| `slots.ts` | `Slot`, `FACTORY_IDS`, `SlotContent`, `slotContent`, `slotLabel`, `assumedSlot`, `matchSlot`, `guideSteps`. RCP-9 assumed slot = phone slot if Brew pressed ≤ 10 min ago, else the picked one; RCP-10 slot contents (user current/old version, factory, other, unread) and the running recipe = the unique slot whose first pour target fits the weight jump |
| `guide.ts` | `guideView(guide, weightG, recipe: Pick<Recipe, "steps">, waitStartMs)`, `stepIndex` — the light-guide text |
| `brew.svelte.ts` | `Brew` (runes) / `createBrew(storage, now)` — the brew state the screen shows |
| `scale.ts` | `connectScale(brew)` — listens to `scale://reading` / `scale://status`, calls `get_status` |

## Brew state (`brew.svelte.ts`)

`createBrew(storage, now)` takes the settings storage (or `null`) and a clock (default
`performance.now`). Fields: `status`, `connected`, `rawG`, `offset`, `netG`, `timer`,
`elapsedMs`, `flow`, `graph: GraphPoint[]` (`{ elapsedMs, flow }`, recorded while the timer
runs, capped at 6000 points ≈ 20 min), `settings`, `target`, `progress`. Methods: `onReading`,
`onStatus`, `tick` (every 250 ms from `App.svelte`), `tare`, `clearTare`, `startStop`,
`reset`, `setDose`, `setRatio`, `setAutoStart`.

Timer and flow use one clock: the frontend's arrival time of each reading. `t_ms` from Rust is
kept in the event but not used for brew maths, so the 250 ms tick and the readings never
disagree. Tare and clear-tare empty the flow window, so the jump in net weight is not a flow.

## Screen (`App.svelte`, `components/`)

`StatusBar` (status dot and text, Tare, Clear when tared) · `WeightDisplay` (net weight,
dimmed when not connected; time; flow) · `RatioPanel` (coffee dose, ratio, target, progress
bar) · `FlowGraph` (SVG; x covers at least 1 minute, y at least 8 g/s) · Start/Stop/Resume and
Reset · auto-start checkbox. Phone-first, max 480 px wide, safe-area padding for the iPhone
notch, follows the system light/dark setting.

## Requirements

- **BRW-1** Tare sets the offset to the current raw weight; displayed weight = raw − offset,
  rounded to 0.1 g. Clearing tare sets the offset to 0.
- **BRW-2** Timer: start, stop (keeps elapsed time), reset (to 0, stopped). Elapsed time comes
  from timestamps, not from counting ticks. Starting a running timer or stopping a stopped one
  changes nothing.
- **BRW-3** Flow rate (g/s) is the least-squares slope of net weight over samples with
  `now − 2000 ms < t ≤ now`; `null` with fewer than 2 samples, a span under 300 ms, or all
  samples at one timestamp. Negative while weight falls.
- **BRW-4** Auto-start: when armed and the timer is at a fresh 0:00 (stopped, nothing
  accumulated), it starts on the first reading with net weight ≥ 1.0 g and trend `rising`.
  A paused timer (stopped with time on it) never auto-starts. Reset re-arms it.
- **BRW-5** Target water = dose × ratio (rounded to 0.1 g); progress = net weight ÷ target, a
  plain number, never below 0. `null` when dose or ratio is missing, not finite, or ≤ 0.
- **BRW-6** Dose, ratio and auto-start are remembered in `localStorage`. Missing, unreadable or
  invalid values fall back to the defaults (dose 15 g, ratio 16, auto-start on) field by field;
  a storage that throws never breaks the app.
- **BRW-7** A disconnect never resets the brew: timer, tare, graph and the last weight are
  kept; the weight is dimmed and the status bar says "Reconnecting…" once the scale has been
  seen. The flow graph is broken at gaps over 1 s instead of drawing a line across them.
- **UI-1** Phone-first single screen; no horizontal scroll at 320 px wide; usable in a desktop
  window.

## Light-guide mode (`docs/light-guide.md`)

While readings carry `guide` (the scale is in light-guide mode), `Brew.guide` is set and the
screen switches: the weight card shows the scale's weight (`shownG`, the scale tared itself);
`GuidePanel` replaces the ratio panel and shows the instruction, pace hint, stage, progress
toward the recipe's final target and the recipe selector (1 Strong, 2 Balanced, 3 Sour, as
numbered on the scale). The app's tare is hidden. Start/Stop/Reset and the auto-start
checkbox stay (owner's request, 2026-11-26). A plain-mode reading switches back.

- **LG-3** Built-in Balanced: pour 40 g, wait 30 s, pour 180 g, wait 5 s, pour 300 g.
- **LG-4** `Learner` turns light switches into steps: a pour target is the smallest multiple of
  5 g at or above the last reading before the switch; a wait is the scale-timer difference in
  whole seconds. A brew is learned only if it was seen from ready to done with every switch in
  order (ready→pour 0, pour s→wait/done s+1, wait s→pour s), no unknown step, no disconnect in
  between, and no missing value. Only recipes whose targets are unknown (Sour, Strong) are
  learned, once; Balanced is built in and never stored or overwritten. "Forget" clears a
  learned recipe so the next complete brew learns it again.
- The wait countdown runs only when the app saw the pour→wait switch itself; otherwise "Wait".
- **LG-5** Step index: pour at stage s → 2s, wait at stage s → 2s − 1, done → past the end.
- **LG-6** Texts: "Start pouring", "Pour to {t} g" / "Pour (target not known yet)",
  "Wait m:ss" counting down / "Wait", "Done", "Follow the light"; pace "Pour faster" /
  "Slow down" while pouring; "Stage n of N" (N only for a known recipe).
- **LG-7** In light-guide mode the app's timer (with auto-start on) starts on the scale's
  ready → first-pour switch and keeps running after the scale's done, through the drawdown,
  until Stop — so Stop gives the total brew time. A new ready (next brew) resets the timer and
  graph. The plain-mode auto-start rule (BRW-4) does not apply to guide readings. A disconnect
  keeps the guide.
- The selected recipe is part of `Settings` (`recipe`, default `balanced`).
