# Light-Guide Mode Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When the scale is in light-guide mode, the app mirrors the scale's recipe: step in words, pace hint, the scale's timer, targets and progress that match the lights.

**Architecture:** Rust decodes a `Guide` from bytes 0–4 (listen-only). The frontend adds two pure modules — `recipes.ts` (built-in Balanced, learning targets from observed switches, storage) and `guide.ts` (view model) — and the brew state switches the screen into guide mode while `reading.guide` is present.

**Tech Stack:** as the app (Tauri 2, Rust, ts-rs, Svelte 5, Vitest).

**Spec:** `docs/light-guide.md` (protocol table and design). Captures: `docs/protocol/capture-2026-11-26-lgm-balanced-complete.txt` (full Balanced brew), `capture-2026-11-26-lgm-balanced.txt` (stopped in stage 3), `capture-2026-11-25-lgm-bloom.txt` (stopped in stage 2).

## Global Constraints

- Listen-only: nothing is written to the scale. Never touch the DFU service.
- Missing values are `null`/`None`, never 0. Pour targets in grams, waits in whole seconds.
- Plain-mode behaviour (byte 0 = `ff`) is unchanged; all existing tests keep passing.
- Requirement IDs: LG-1..LG-8 (below); tests name them.

## Requirements

| ID | Requirement |
|---|---|
| LG-1 | Byte 0 ≠ `ff` → `guide = Some { stage = b0>>4, step (low nibble 0 ready, 9 pour, 2 wait, 4 done, else unknown), timer_ms = 24-bit LE bytes 2–4 × 100, pace = b1 low nibble (0 ok, 1 faster, 2 slower, else unknown) }`. `ff` → `None`. |
| LG-2 | Trend = high nibble of byte 1 in both modes (`0` steady, `1` rising, `2` falling, else unknown). |
| LG-3 | Built-in Balanced = pour 40, wait 30, pour 180, wait 5, pour 300. |
| LG-4 | Learning: on a pour→(wait or done) switch, the target = smallest multiple of 5 g ≥ the last weight seen in that pour step; on a wait→pour switch, the wait = round((timer now − timer at wait start) / 1000) s. A learned recipe is saved only when the brew reaches Done; a saved recipe replaces the stored one by name. |
| LG-5 | Step index: pour at stage s → 2s; wait at stage s → 2s − 1; done → past the end. |
| LG-6 | Guide text: ready "Start pouring"; pour "Pour to {t} g" or "Pour (target not known yet)"; wait "Wait m:ss" counting down when the length is known, else "Wait"; done "Done"; pace faster "Pour faster", slower "Slow down". "Stage {n} of {N}" with N known only from a known recipe. |
| LG-7 | In guide mode the screen shows the guide line, the recipe selector and progress = weight ÷ final pour target (null if unknown); the ratio panel and tare are hidden. *(Changed 2026-11-26 at the owner's request: Start/Stop/Reset stay, and the app timer starts at the scale's first pour and runs until Stop.)* |
| LG-8 | `POURX_FAKE_SCALE=lgm` replays the complete Balanced capture. |

## Review Focus

- Leaving guide mode mid-brew (scale switched to plain) → screen returns to plain mode; no learned recipe is saved (LG-4). Test in Task 4.
- A brew abandoned mid-way → never saved; stored recipe untouched (LG-4). Task 3 test `lg_4_incomplete_not_saved`.
- Disconnect during a guide brew → guide line kept (dimmed) like BRW-7. Task 4.
- Reading bursts with the same timer value / switch inside one burst → learning still uses the last reading before the switch. Task 3 replays real captures.
- Corrupt stored recipes → fall back to built-ins. Task 3.

---

### Task 1: Decode the guide (Rust)

**Files:** Modify `src-tauri/src/protocol.rs`, `docs/modules/protocol.md`.
**Produces:** `Guide { stage: u8, step: GuideStep, timer_ms: u32, pace: Pace }` (serde lowercase enums, ts-rs exported), `Reading.guide: Option<Guide>`.

- [ ] Failing tests: `lg_1_plain_has_no_guide` (`ff 00 ff ff ff 1c 07 00` → `guide None`); `lg_1_ready` (`00 00 00 00 00 00 00 00` → stage 0 Ready, timer 0); `lg_1_pour_with_hint` (`19 12 82 01 00 …` → stage 1, Pour, timer 38_600 ms, pace Slower, trend Rising); `lg_1_wait` (`12 00 …` → stage 1 Wait); `lg_1_done` (`34 10 1f 05 00 …` → stage 3, Done, 131_100 ms); `lg_1_blinking` (`29 01 …` → pace Faster, trend Steady); `lg_2_trend_nibble` (`00 11 …` → Rising, Faster); `lg_1_complete_capture` (every c3 line of the complete capture decodes; the sequence of distinct b0 values is `00,09,12,19,22,29,34`).
- [ ] Implement; old PRO tests still pass (the `30` case stays trend Unknown).
- [ ] clippy, fmt; update protocol doc; commit.

### Task 2: Replay the light-guide capture

**Files:** Modify `src-tauri/src/replay.rs`, `src-tauri/src/lib.rs`, copy the complete capture to `src-tauri/tests/fixtures/capture-lgm.txt`.
- [ ] Failing test `lg_8_lgm_capture_parses` (`ReplayLink::lgm()` has > 500 entries, first payload byte 0 = `00`).
- [ ] `POURX_FAKE_SCALE=lgm` → `ReplayLink::lgm()`, `=1` unchanged. Commit.

### Task 3: Recipes and learning (TS)

**Files:** Create `src/lib/recipes.ts`, `tests/recipes.test.ts`, `tests/fixtures.ts` (reads capture files with `node:fs` and decodes c3 lines into `{ weightG, guide }` — a test-only TS decoder mirroring LG-1, used only in tests).
**Produces:** `type Step = { kind: "pour"; targetG: number | null } | { kind: "wait"; seconds: number | null }`; `type Recipe = { name: RecipeName; steps: Step[] }`; `type RecipeName = "sour" | "balanced" | "strong"`; `BUILT_IN: Record<RecipeName, Recipe>` (sour/strong have empty steps); `class Learner { constructor(); observe(guide: Guide, weightG: number): void; result(name): Recipe | null /* non-null only after Done */ }`; `loadRecipes(storage): Record<RecipeName, Recipe>`; `saveRecipe(storage, r)`.
- [ ] Failing tests: `lg_3_balanced_built_in`; `lg_4_learns_balanced_from_capture` (complete capture → exactly 40/30/180/5/300); `lg_4_incomplete_not_saved` (the two incomplete captures → `result` null); `lg_4_round_up_to_5` (last reading 179.6 → 180; 180.0 → 180; 39.1 → 40); `lg_4_storage` (round-trip; corrupt JSON → built-ins; a throwing storage → built-ins).
- [ ] Implement; commit.

### Task 4: Guide view and screen

**Files:** Create `src/lib/guide.ts`, `tests/guide.test.ts`, `src/components/GuidePanel.svelte`. Modify `src/lib/brew.svelte.ts`, `src/App.svelte`, `src/components/WeightDisplay.svelte`, `src/components/StatusBar.svelte`, `tests/brew.test.ts`, `docs/modules/frontend.md`.
**Produces:** `guideView(guide: Guide, weightG: number, recipe: Recipe, waitStartMs: number | null): { title: string; pace: string | null; stage: string; target: number | null; progress: number | null; total: number | null }`. Brew gains `guide: Guide | null`, `recipeName`, `recipes`, `setRecipe(name)`, `view` (derived).
- [ ] Failing tests (`guide.test.ts`): `lg_5_step_index`; `lg_6_texts` (ready / pour known / pour unknown / wait countdown "Wait 0:24" at 6 s into a 30 s wait / wait unknown / done / pace texts / "Stage 2 of 3" vs "Stage 2"); progress = 182.5/300.
- [ ] Failing tests (`brew.test.ts`): `lg_7_guide_mode_does_not_autostart_app_timer`; `lg_7_leaving_guide_mode` (guide then plain reading → `guide` null, nothing saved); `lg_4_learned_recipe_saved_on_done` (replay complete capture through `onReading` with recipe "sour" → stored sour = 40/30/180/5/300); `lg_7_disconnect_keeps_guide`.
- [ ] Implement `guide.ts`, brew wiring, `GuidePanel` (guide line, pace, stage, progress bar, recipe selector), WeightDisplay shows the scale timer in guide mode, StatusBar hides Tare in guide mode, App hides controls/ratio in guide mode.
- [ ] `bun run test`, `bun run check`; visual check with `POURX_FAKE_SCALE=lgm bun run tauri dev` (screenshots at ready, bloom wait, final pour, done); commit.
