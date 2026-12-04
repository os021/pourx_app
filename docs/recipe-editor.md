# Recipe editor — design

Requested by the owner on 2026-12-04: "I must be able to set the brew recipe", first recipe
15 g coffee → 250 g water. Approach B (step editor starting from a scaled template) and the
"phone slot" for choosing a recipe from the app were chosen by the owner.

## Intent

The scale's light guide only knows three factory recipes (all 20 g → 300 g). The owner wants
to brew their own recipes with the light ring guiding them: write recipes in the app, put them
on the scale, and pick which one to brew from the phone. Since the app wrote the recipe, it
also knows its exact targets, so the guide panel shows the truth instead of learned guesses.

## What the scale can and cannot do (verified 2026-12-04, `protocol/commands.md`)

- **Can:** store a recipe in slot 1, 2 or 3 = recipe 1, 2, 3 on the scale (both buttons cycle
  them in light-guide mode); report the 16-byte id stored in each slot.
- **Cannot:** be told by the app which recipe to run, or tell the app which one is selected.
  The "brew now" slot 0 + start command puts the scale in phone-guided mode: the ring stays
  pulsing white and only the timer runs. The stream never names the recipe.
- So "choosing in the app" = uploading the chosen recipe into one agreed slot (the **phone
  slot**, default 1) just before brewing; the owner then starts that recipe on the scale.

## Goals

- **Recipes screen**: a list of the owner's recipes and an editor for one recipe.
- **Editor**: name, coffee dose (g), total water (g), and steps. Steps are
  **Pour** to a cumulative target (g) within a duration (s), **Wait** (s), **Stir** (s).
  Live: ratio (water ÷ dose, shown as 1:16.7), total time, and validation messages.
- **New recipe** starts from the template scaled to the entered dose and water (RCP-3). The
  first recipe the app offers is 15 g → 250 g.
- **Send to scale → 1 / 2 / 3**: stores the recipe in that slot. Shows what the slot holds
  now (one of the owner's recipes, a factory recipe, or "unknown recipe") before overwriting.
- **Brew** (on a recipe): uploads it to the phone slot unless that slot already holds it, then
  tells the owner: "On the scale: press circle, select recipe {n}, press circle to start."
- **Slot contents**: read on every connect and after every upload; shown in the list.
- **Guide panel**: while the scale runs one of the owner's recipes, shows its exact targets,
  step count and progress to its total water (existing LG texts, now with real numbers).
- **Which recipe is running** (RCP-9): after Brew, the phone slot's recipe is assumed; at the
  first pour→wait switch the app checks the target against the three slots and corrects
  itself if another slot matches uniquely.
- **Factory templates**: Balanced, Strong and Sour (website values, 20 g → 300 g) can be
  opened as templates, so a factory recipe can be put back approximately.

## Non-goals

- Restoring the factory recipes byte-exactly (their stages were never read).
- Tolerance, volume, auto-off or brightness settings in the app.
- Phone-guided brewing (slot 0 + start): the ring does not guide in that mode.
- Syncing recipes between devices.

## Anti-goals

- **Bricking the scale.** Only the verified upload and slot-read commands are ever sent
  (RCP-11). Never DFU, never calibration, never undecoded bytes.
- Uploading during a brew (the scale is following a recipe right now).
- Overwriting a slot without saying what is in it.
- Showing a target that is not the running recipe's target. If unsure, say "Follow the light".
- Losing an edited recipe because of a failed upload or a disconnect.

## Constraints

- One Bluetooth connection to the scale; the upload goes over the app's existing connection.
- Linux and iPhone (CoreBluetooth); `tauri-plugin-blec` `send_data_to` / `subscribe_to`.
- Project rules (`CLAUDE.md`): only `blec_link.rs` talks to Bluetooth; recipe logic in
  `src/lib/*.ts`; components only display; ts-rs for shared types; tests first, named by
  requirement ID; clippy `-D warnings` and fmt.

## The protocol used (see `protocol/commands.md` for the evidence)

Upload of N stages to slot s (each line waits for its reply; reply `60 <cmd> 00 …` = OK):

| # | Char | Bytes | OK reply |
|---|---|---|---|
| 1 | CTL | `0e 32` | `60 0e 00` |
| 2 | CTL | `06` | `60 06 00` |
| 3 | CTL | `01 00 <s>` | `60 01 00` |
| 4 | PKG | `00 00 10` + 16-byte id | `60 02 00 00 00 10` |
| 5 | PKG | `00 01 01 <N>` | `60 02 00 00 01 01` |
| 6 | PKG | per stage i: `01 <i> 08 <type> 00 <time×10 u24 LE> <weight×10 u24 LE>` | `60 02 00 01 <i> 08` |
| 7 | CTL | `0e c8` | `60 0e 00` |
| 8 | CTL | `08 00` | `60 08 00` (`07` = incomplete) |
| 9 | CTL | `0f 01 02 00 00 04 04` | `60 0f 00` |

Read slot s: CTL `07 00 <s> 00 00` → `60 07 00` + 16-byte id. Factory ids (read 2026-12-04,
before any upload): slot 1 `02 00…` (Strong), slot 2 `01 00…` (Balanced), slot 3 `03 00…` (Sour).

Stages: a start stage (type 0, 0 s, 0 g), then one per step with **cumulative** time and
**cumulative** poured weight: Pour → type 1, weight = its target; Wait → type 2; Stir → type 3
(weight unchanged). Example, the 15 g → 250 g template (RCP-3):

| Step | Stage (type, s, g) |
|---|---|
| start | 0, 0, 0 |
| Pour to 30 g in 10 s | 1, 10, 30 |
| Wait 30 s | 2, 40, 30 |
| Pour to 150 g in 40 s | 1, 80, 150 |
| Wait 5 s | 2, 85, 150 |
| Pour to 250 g in 30 s | 1, 115, 250 |

## Requirements

- **RCP-1** A recipe is `{ id, name, doseG, waterG, steps }`; steps are `pour { targetG,
  seconds }`, `wait { seconds }`, `stir { seconds }`. Saved in `localStorage`
  (`pourx.userRecipes`); unreadable entries are dropped one by one, a throwing storage never
  breaks the app.
- **RCP-2** Valid when: name not empty; dose and water > 0; 1–15 steps that alternate
  pour, pause (wait or stir), pour, …, pour (the stream numbers stages that way, LG-5); pour
  targets strictly increase; the last pour target equals the total water; every duration is a whole number of seconds 1–600; every
  target is a multiple of 0.1 g ≤ 2000 g. Invalid recipes can be saved but not sent; the
  editor names each problem. Save needs only every number (dose, water, targets, seconds) to
  be finite; otherwise the editor names the field.
- **RCP-3** Template for dose d and water w: pour to round5(2d) in 10 s, wait 30 s, pour to
  round5(0.6 w) in 40 s, wait 5 s, pour to w in 30 s (round5 = nearest multiple of 5 g).
  15 g → 250 g gives 30 / 30 s / 150 / 5 s / 250 (table above). Factory templates use the
  website values (`protocol/commands.md`, "Built-in recipes").
- **RCP-4** `toStages(recipe)` → the stage list above. Rust re-checks it (RCP-6) before sending.
- **RCP-5** A recipe gets a new random 16-byte id every time it is saved with changed steps.
  The app keeps a map id → recipe (also for ids no longer current, until the slot is
  overwritten), so slot contents are recognised after edits and restarts.
- **RCP-6** `protocol.rs` encodes an upload from `(slot 0–3, id, stages)` into the packet list
  of the table, and refuses: slot > 3, fewer than 2 or more than 16 stages (start + 15 steps), first stage not
  type 0, a type outside 0–4, time or weight decreasing, values ≥ 2²⁴. Byte-exact tests use
  the 2026-12-04 upload (`p10:30,b10,p15:30`).
- **RCP-7** `scale.rs` runs an upload as a sequence: write, wait up to 3 s for the reply on
  CTL, check `60 <cmd> 00` (and the echo for PKG packets), stop at the first bad reply or
  timeout (no retries: a resent PKG packet could be stored twice).
  After a stop it sends `0e c8` (readings back to 200 ms) and reports the failing step.
  After success or failure it reads the slot back; success means the slot holds the new id. Readings keep flowing to the frontend during the upload.
- **RCP-8** Uploads are refused while the scale is mid-brew (in light-guide mode, any guide
  step but `ready` and `done`: `pour`, `wait`, or `unknown` such as a stir stage) or not connected; one upload at a time. A disconnect during an upload
  fails it; the recipe in the app is never changed by a failed upload.
- **RCP-9** Running recipe: when the scale goes to ready in light-guide mode, the app assumes
  the phone slot if Brew was pressed in the last 10 minutes, otherwise the recipe the owner
  last picked in the guide panel (today's selector, now listing slot contents). At the first
  pour→wait switch it takes the last reading before the switch (b) and the first after it
  (a); a slot matches if its first pour target T satisfies b ≤ T < a (the scale switches on the
  first reading above the target). If exactly one slot matches, that slot is used; otherwise,
  if the assumed slot's own first pour target T is known and does not satisfy b ≤ T < a, the
  running recipe is unknown for the rest of this brew: no targets ("Follow the light") and no
  learning; else the assumption stays. A pick in the guide panel makes the picked slot the
  running one at once, and so does Brew unless a brew is in progress. Factory recipes keep LG-3/LG-4 (Balanced built in, others learned).
- **RCP-10** Slot reads happen on every connect and after every upload, up to 3 attempts 1 s
  apart; while unknown the list shows "–" and the guide treats slot n as its factory recipe
  (1 Strong, 2 Balanced, 3 Sour; LG-3, LG-4). Ids of the owner's recipes show the recipe name; factory ids show
  Strong / Balanced / Sour; other ids show "Unknown recipe".
- **RCP-11** Only these bytes are ever written: the nine upload commands of the table and
  `07 00 <s> 00 00`. A test checks every byte sequence the Rust side can produce against this
  list.
- **RCP-12** The phone slot is a setting (1–3, default 1), remembered with the other settings.
- **RCP-13** A Stir step's code in the stream is not known yet (the factory recipes never
  showed it). While the guide step is `unknown` the panel says "Follow the light"; the first
  brew with a stir is recorded to learn the code.

## Design

**Rust**
- `protocol.rs`: `Stage { kind: StageKind, time_s: f64, weight_g: f64 }` (ts-rs),
  `encode_upload(slot, id, &[Stage]) -> Result<Vec<Packet>, String>` with
  `Packet { char: Char::{Ctl, Pkg}, bytes, expect }`, `encode_read_slot(slot)`,
  `parse_reply(&[u8]) -> Reply`. Pure, tested byte for byte.
- `scale.rs`: architecture change — the supervisor gains a command channel. `run` takes an
  `mpsc::Receiver<Request>` (`Upload { slot, id, stages, done: oneshot }`,
  `ReadSlots { done }`). During a session it handles requests; `ScaleLink::connect` also
  receives CTL notifications as `LinkEvent::Reply(bytes)`, and the link gets
  `write(char, bytes, with_response)`. The upload sequence (RCP-7) lives here, generic over
  the link, tested with the fake link (good run, bad reply, timeout, disconnect).
- `blec_link.rs`: subscribes to CTL (`ae810001`) as well as the weight stream; implements
  `write` with `send_data_to` (CTL with response, PKG without, as in the tests).
- `replay.rs`: the fake links answer uploads OK so the editor works with
  `POURX_FAKE_SCALE`.
- `lib.rs`: commands `upload_recipe(slot, id, stages) -> Result<UploadResult, String>` and
  `read_slots() -> [Option<[u8;16]>; 3]`, wiring only.

**Frontend**
- `src/lib/userRecipes.ts` (pure): types, `template(dose, water)`, `validate`, `toStages`,
  `ratio`, `totalSeconds`, load/save, id map (RCP-1–5).
- `src/lib/slots.ts` (pure): slot contents from ids (RCP-10), running-recipe choice (RCP-9).
- `brew.svelte.ts`: slot state, upload state (`idle | sending | ok | failed(message)`), Brew,
  phone slot setting; the guide uses the running recipe.
- Components: `RecipeList`, `RecipeEditor`, `SlotPicker`; a Recipes / Brew switch at the top
  of the screen. Phone-first, no horizontal scroll at 320 px (UI-1).

## Verification

- Rust: encoder byte tests (RCP-6, RCP-11), reply parser tests, supervisor upload tests with
  the fake link (RCP-7, RCP-8).
- Fake-link test: an upload while readings keep arriving every 50 ms still forwards every
  reading.
- Vitest: template (15/250 → table), validation cases, stages, ratio, storage robustness,
  slot naming, running-recipe choice including the 10-minute rule and unique-match rule.
- On the scale (owner): send the 15 g → 250 g recipe to slot 1 with Brew, brew it in
  light-guide mode, and check the light turns red at 30 g and 150 g and the app shows the same
  targets.

## Left to the builder

Styling, wording of messages, how steps are reordered or deleted in the editor, the exact
layout of the slot picker, how upload progress is shown.
