# Recipe Editor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Write recipes in the app, store them on the scale's light-guide buttons (slots 1–3),
"choose" one from the phone through the phone slot, and show the running recipe's exact
targets in the guide panel.

**Architecture:** Rust gains the write path: `protocol.rs` encodes the verified upload and
slot-read packets (pure, byte-tested, allow-listed); `scale.rs`'s supervisor takes requests on
a channel and runs them inside the session while readings keep flowing; `blec_link.rs`
subscribes to CTL and writes; `replay.rs` gets a fake scale that answers like the real one.
The frontend adds pure `userRecipes.ts` and `slots.ts`, wires them into `brew.svelte.ts`, and
adds a Recipes screen. Architecture change: the app now writes to the scale (owner's decision,
2026-12-04; `CLAUDE.md` updated by the owner).

**Tech Stack:** Tauri 2, Rust (tokio, ts-rs, serde), tauri-plugin-blec 0.20, Svelte 5 runes,
TypeScript, Vitest, Bun.

**Spec:** `docs/recipe-editor.md` (RCP-1..13). Evidence: `docs/protocol/commands.md`.

## Global Constraints

- Only these bytes are ever written (RCP-11): CTL `0e 32`, `06`, `01 00 <s>`, `0e c8`, `08 00`,
  `0f 01 02 00 00 04 04`, `07 00 <s> 00 00`; PKG `00 00 10`+16 bytes, `00 01 01 <n>`,
  `01 <i> 08 <type 0–3> 00 <u24 LE> <u24 LE>`. Slots 0–3. Never DFU, never calibration.
- CTL writes use `WriteType::WithResponse`, PKG writes `WithoutResponse` (as in the verified
  tests).
- Reply OK = `60 <cmd> 00`; PKG replies are `60 02 00` + the packet's first 3 bytes.
- Missing values `null`/`None`. Ratios are plain numbers. Only `blec_link.rs` touches
  Bluetooth; recipe logic only in `src/lib/*.ts`; components only display.
- Recipe ids cross the boundary as 32 lowercase hex characters.
- Factory slot ids: `02` + 30×`0` = Strong, `01…` = Balanced, `03…` = Sour.
- Tests first, named by requirement ID (`rcp_6_…`, `RCP-6 …`). `cargo clippy -- -D warnings`,
  `cargo fmt --check`, `bun run check`, `bun run test` green at every commit.
- Each task updates its module document (`docs/modules/*.md`) in the same commit.

## Review Focus

1. **Disconnect mid-upload** → the request fails with a message, the session ends normally
   (Disconnected → scanning), no later reply is misread as the next command's. Test in Task 3.
2. **Readings during an upload** → every reading is still forwarded (the screen must not
   freeze for 2 s). Test in Task 3.
3. **Upload requested mid-brew or while disconnected** → refused in Rust, whatever the UI
   shows. Tests in Task 3.
4. **Corrupt `localStorage`** (bad JSON, wrong types, one bad recipe among good ones) → good
   recipes survive, nothing throws. Test in Task 6.
5. **Editing a recipe that is on the scale** → it gets a new id, the old id still names the
   slot ("<name> (old version)") until overwritten. Test in Task 6/7.

---

### Task 1: Encode uploads and slot reads (Rust, pure)

**Files:** Modify `src-tauri/src/protocol.rs`, `docs/modules/protocol.md`.

**Interfaces — Produces:**
- `pub type RecipeId = [u8; 16];`
- `#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS)] #[serde(rename_all =
  "lowercase")] pub enum StageKind { Start, Pour, Wait, Stir }` (bytes 0, 1, 2, 3; ts-rs export)
- `#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)] pub struct Stage { pub kind:
  StageKind, pub time_s: f64, pub weight_g: f64 }` (ts-rs export)
- `#[derive(Debug, Clone, Copy, PartialEq, Eq)] pub enum Char { Ctl, Pkg }`
- `#[derive(Debug, Clone, PartialEq)] pub struct Packet { pub char: Char, pub bytes: Vec<u8>,
  pub expect: Vec<u8> }` — `expect` is the OK-reply prefix.
- `pub fn encode_upload(slot: u8, id: &RecipeId, stages: &[Stage]) -> Result<Vec<Packet>, String>`
- `pub fn encode_read_slot(slot: u8) -> Result<Packet, String>`
- `pub fn parse_slot_id(reply: &[u8]) -> Option<RecipeId>` — `60 07 00` + 16 bytes.
- `pub fn is_allowed(char: Char, bytes: &[u8]) -> bool` — the RCP-11 allow-list.
- `pub fn id_to_hex(&RecipeId) -> String`, `pub fn id_from_hex(&str) -> Result<RecipeId, String>`

- [ ] **Step 1: Failing tests** in `protocol.rs`:
  - `rcp_6_encodes_verified_upload`: slot 1, id `95d62a0ffa59498383a183fc027a76a9`, stages
    (start 0/0), (pour 10/30), (wait 20/30), (pour 35/60) → exactly, in order:
    CTL `0e 32` exp `60 0e 00`; CTL `06` exp `60 06 00`; CTL `01 00 01` exp `60 01 00`;
    PKG `00 00 10 95 d6 2a 0f fa 59 49 83 83 a1 83 fc 02 7a 76 a9` exp `60 02 00 00 00 10`;
    PKG `00 01 01 04` exp `60 02 00 00 01 01`; PKG `01 00 08 00 00 00 00 00 00 00 00`;
    `01 01 08 01 00 64 00 00 2c 01 00`; `01 02 08 02 00 c8 00 00 2c 01 00`;
    `01 03 08 01 00 5e 01 00 58 02 00` (each exp `60 02 00 01 <i> 08`); CTL `0e c8` exp
    `60 0e 00`; CTL `08 00` exp `60 08 00`; CTL `0f 01 02 00 00 04 04` exp `60 0f 00`.
  - `rcp_6_refuses_bad_input`: slot 4; 1 stage; 17 stages; first stage not Start; time
    decreasing; weight decreasing; time 1_677_721.6 s (≥ 2²⁴ tenths); negative weight;
    a Start stage after index 0 — each `Err`.
  - `rcp_6_rounds_tenths`: pour time 12.34 s → `7b 00 00`; weight 0.05 g → `01 00 00`
    (round half away from zero, `f64::round`).
  - `rcp_10_read_slot`: `encode_read_slot(3)` → CTL `07 00 03 00 00` exp `60 07 00`;
    `encode_read_slot(4)` → `Err`; `parse_slot_id` of the 2026-12-04 reply
    `60 07 00 95 d6 … a9` → the id; of `60 07 07 …` or a 10-byte reply → `None`.
  - `rcp_11_everything_produced_is_allowed`: for every slot 0–3 and stage counts 2, 4, 16
    with all kinds, every packet of `encode_upload` and `encode_read_slot` passes `is_allowed`.
  - `rcp_11_rejects_other_bytes`: `is_allowed` is false for CTL `0c 06 03 ff` (brightness),
    `0f 01 04 01 01 01 00 01 00 00 01 03 01`, `07 00 04 00 00`, empty, PKG `01 00 08 04 …`
    (type 4), PKG `00 00 10` + 15 bytes, and anything on a `Char` it doesn't belong to.
  - `rcp_5_hex_roundtrip`: `id_from_hex(id_to_hex(x)) == x`; uppercase accepted; 31 chars,
    non-hex → `Err`.
- [ ] **Step 2:** `cargo test --manifest-path src-tauri/Cargo.toml protocol` → FAIL (not defined).
- [ ] **Step 3:** Implement. Stage packet = `01 <i> 08 <kind> 00` + `round(time_s*10)` and
  `round(weight_g*10)` as u24 LE.
- [ ] **Step 4:** Tests PASS; clippy, fmt clean; ts-rs writes `src/lib/types/Stage.ts`,
  `StageKind.ts`.
- [ ] **Step 5:** Update `docs/modules/protocol.md` (upload/slot section + RCP-5/6/10/11
  summaries). Commit `feat(protocol): encode recipe uploads and slot reads (RCP-6, RCP-11)`.

### Task 2: Fake scale that answers commands (Rust)

**Files:** Modify `src-tauri/src/replay.rs`, `docs/modules/scale.md`.

**Interfaces — Consumes:** Task 1 (`Char`, `RecipeId`, `parse_slot_id` format).
**Produces:**
- `pub struct FakeScale { slots: [RecipeId; 4], selected: Option<u8>, pending: Option<RecipeId>,
  writes: usize, pub fail_at: Option<usize>, pub silent_at: Option<usize> }`
- `impl FakeScale { pub fn factory() -> Self; pub fn answer(&mut self, char: Char, bytes: &[u8])
  -> Option<Vec<u8>> }` — `None` = no reply (used for `silent_at`). Replies like the real scale:
  CTL → `60 <cmd> 00`, except `07 00 s 00 00` → `60 07 00` + slot id; PKG → `60 02 00` + first
  3 bytes. `01 00 s` selects s, `00 00 10`+id sets pending, `08 00` stores pending into the
  selected slot (if the count packet was seen and all stages arrived, else replies
  `60 08 07` and stores nothing). `fail_at = Some(n)`: the n-th write (0-based) gets status `07`.
- `ReplayLink` keeps a `FakeScale` behind `Arc<Mutex<…>>` and the session's `tx`, and implements
  `write` (Task 3's trait method) by sending `LinkEvent::Reply(answer)` on `tx`.

- [ ] **Step 1: Failing tests:** `rcp_7_fake_stores_full_upload` (feed Task 1's verified packet
  list → slot 1 reads back the id); `rcp_7_fake_rejects_upload_without_count` (drop the
  `00 01 01` packet → `08 00` answers `60 08 07`, slot 1 still `02 00…`);
  `rcp_7_fake_factory_ids` (slots 1–3 = `02…`, `01…`, `03…`).
- [ ] **Step 2:** Run → FAIL.  **Step 3:** Implement `FakeScale`.  **Step 4:** PASS, clippy, fmt.
- [ ] **Step 5:** Commit `test(replay): fake scale answers upload commands`.

### Task 3: Supervisor runs requests inside the session (Rust)

**Files:** Modify `src-tauri/src/scale.rs`, `src-tauri/src/replay.rs` (trait impl),
`src-tauri/src/blec_link.rs` (stub `write` returning `Err("not implemented")` until Task 4),
`docs/modules/scale.md`.

**Interfaces — Consumes:** Tasks 1–2. **Produces:**
- `LinkEvent::Reply(Vec<u8>)` (CTL notification).
- `ScaleLink::write(&self, address: &str, char: Char, bytes: &[u8]) -> impl Future<Output =
  Result<(), String>> + Send`.
- `pub enum Request { Upload { slot: u8, id: RecipeId, stages: Vec<Stage>,
  done: oneshot::Sender<Result<(), String>> }, ReadSlots { done:
  oneshot::Sender<Result<[Option<RecipeId>; 3], String>> } }`
- `pub async fn run<L, S>(link: L, sink: S, clock: Instant, requests: mpsc::Receiver<Request>) -> !`
- `pub const REPLY_TIMEOUT: Duration = Duration::from_secs(3);`

Behaviour: the session loop `select!`s over link events and requests. Outside a session
(scanning/connecting/backoff) every request is answered `Err("Not connected")` immediately.
`exchange(packet)` checks `is_allowed` (refuses otherwise), writes, then waits up to
`REPLY_TIMEOUT` for a `Reply`, forwarding every `Data` reading meanwhile; `Disconnected` fails
the exchange and ends the session after answering the request. A reply not starting with
`expect` fails with `"<step>: scale answered <hex>"`. After a failure past step 1 it sends
`0e c8` (best effort). Upload: refused with `"The scale is brewing"` if the last decoded reading
has guide step Pour or Wait. After the sequence (success or failure, unless disconnected) it
reads the slot back; `Ok(())` only if it holds `id`, else `Err("The scale did not store the
recipe")`. ReadSlots: three `encode_read_slot` exchanges.

- [ ] **Step 1: Failing tests** (tokio paused time, scripted `FakeLink` extended with a
  `FakeScale` and a write log):
  - `rcp_7_upload_ok` → `Ok(())`, write log equals Task 1's packet list + `07 00 01 00 00`.
  - `rcp_7_bad_reply_stops` (`fail_at = Some(4)`, the count packet) → `Err` naming that step;
    no stage packets written; `0e c8` written after the failure; slot read back.
  - `rcp_7_timeout_stops` (`silent_at = Some(2)`) → `Err` after 3 s; nothing resent.
  - `rcp_7_readings_flow_during_upload`: the link sends a reading every 50 ms during the upload;
    the sink receives every one.
  - `rcp_8_refused_mid_brew`: last reading `19 00 …` (pour) → `Err("The scale is brewing")`,
    nothing written. Same for `12 …` (wait). `00 …` (ready) and `ff …` (plain) are allowed.
  - `rcp_8_not_connected`: request sent while `find` returns `Ok(None)` forever → `Err("Not
    connected")` within 1 s.
  - `rcp_8_disconnect_mid_upload`: `Disconnected` after the 3rd write → request `Err`, status
    `Disconnected`, then `Scanning`.
  - `rcp_10_read_slots` → `Ok([Some(02…), Some(01…), Some(03…)])`.
  - Existing SCL tests keep passing (update their `run` calls with a dropped-sender channel).
- [ ] **Step 2:** Run → FAIL.  **Step 3:** Implement.  **Step 4:** PASS, clippy, fmt.
- [ ] **Step 5:** `docs/modules/scale.md`: requests, RCP-7/8, the architecture change
  ("the supervisor now also writes, only allow-listed packets"). Commit
  `feat(scale): run recipe uploads and slot reads in the session (RCP-7, RCP-8)`.

### Task 4: Bluetooth writes and Tauri commands (Rust)

**Files:** Modify `src-tauri/src/blec_link.rs`, `src-tauri/src/lib.rs`, `docs/modules/scale.md`,
`docs/README.md` (remove "It only listens…"; say it writes recipes, only verified commands),
`docs/architecture.md` (diagram: requests channel frontend → `lib.rs` → `scale::run` →
link `write`).

**Interfaces — Consumes:** Task 3. **Produces (Tauri commands):**
- `upload_recipe(slot: u8, id: String, stages: Vec<Stage>) -> Result<(), String>`
- `read_slots() -> Result<[Option<String>; 3], String>` (hex ids)

- [ ] **Step 1: Failing test** `rcp_4_connect_subscribes_ctl` in `blec_link.rs`: extend
  `link_up` to take the subscribe step as one future that subscribes WEIGHT then CTL; test that
  a failing CTL subscribe still runs the cleanup (disconnect), like
  `scl_1_failed_subscribe_disconnects`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** `connect`: after WEIGHT, `subscribe_to(address, CTL, Some(SERVICE), …)` sends
  `LinkEvent::Reply`. `write`: `send_data_to(address, CTL|PKG uuid, Some(SERVICE), bytes,
  WithResponse|WithoutResponse)`. `lib.rs`: create `mpsc::channel::<Request>(4)`, manage the
  sender, pass the receiver to `run`; the two commands build a `Request`, await the oneshot
  (`"Scale stopped"` if dropped), convert hex. No logic beyond that.
- [ ] **Step 4:** Tests PASS, clippy, fmt. `POURX_FAKE_SCALE=1 bun run tauri dev` starts.
- [ ] **Step 5:** Commit `feat: send recipes to the scale over Bluetooth (RCP-4)`.

### Task 5: User recipes (TS, pure)

**Files:** Create `src/lib/userRecipes.ts`, `tests/userRecipes.test.ts`; modify
`docs/modules/frontend.md`.

**Interfaces — Consumes:** `src/lib/types/Stage.ts` (Task 1). **Produces:**
- `type UserStep = { kind: "pour"; targetG: number; seconds: number } | { kind: "wait"; seconds:
  number } | { kind: "stir"; seconds: number }`
- `type UserRecipe = { id: string; name: string; doseG: number; waterG: number; steps: UserStep[] }`
- `template(doseG: number, waterG: number, id: string): UserRecipe` (RCP-3; name
  `"{dose} g → {water} g"`)
- `FACTORY_TEMPLATES: Record<RecipeName, UserStep[]>` (20 g → 300 g, from `commands.md`):
  Balanced 40/10, w30, 180/45, w5, 300/20; Strong 40/10, w30, 120/15, w10, 180/10, w10, 240/10,
  w15, 300/10; Sour 40/10, w30, 70/5, w5, 100/5, w10, 130/5, w10, 170/10, w10, 210/10, w10, 300/20.
- `validate(r: UserRecipe): string[]` (RCP-2; empty = valid)
- `toStages(r: UserRecipe): Stage[]` (RCP-4)
- `ratioOf(r): number | null`, `totalSeconds(r): number`
- `newId(random?: (a: Uint8Array) => Uint8Array): string` (default `crypto.getRandomValues`)
- `withEdits(saved: UserRecipe, edited: UserRecipe, newId: () => string): UserRecipe` — new id
  iff `steps` differ (RCP-5)
- `loadUserRecipes(storage)`, `saveUserRecipes(storage, list)` (key `pourx.userRecipes`)
- `type KnownIds = Record<string, { name: string; steps: UserStep[] }>`;
  `loadKnownIds(storage)`, `rememberId(storage, known, r): KnownIds` (key `pourx.knownIds`)

- [ ] **Step 1: Failing tests:** `RCP-3 template 15/250` → steps exactly pour 30/10, wait 30,
  pour 150/40, wait 5, pour 250/30; `RCP-3 template 18/300` → 35, 180, 300; `RCP-4 toStages` →
  the design's table (start 0/0, 1/10/30, 2/40/30, 1/80/150, 2/85/150, 1/115/250), stir keeps
  weight; `RCP-2` one test per rule (empty name, dose 0, 0 steps, 16 steps, starts with wait,
  two pours in a row, wait-stir in a row, ends with wait, targets not increasing, last target ≠
  water, duration 0 / 601 / 1.5, target 2000.1, target 30.05) each giving a message, and the
  template + all three factory templates valid; `RCP-1 storage` — bad JSON → `[]`, one bad
  entry among two good → two good, throwing storage → `[]` and save does not throw;
  `RCP-5 withEdits` new id only when steps change; `newId` 32 lowercase hex; ratio 250/15 →
  16.666…; totalSeconds of the template → 115.
- [ ] **Step 2:** `bun run test userRecipes` → FAIL.  **Step 3:** Implement.  **Step 4:** PASS,
  `bun run check`.
- [ ] **Step 5:** Doc row in `frontend.md`. Commit `feat: user recipes, template and validation
  (RCP-1..5)`.

### Task 6: Slot contents and the running recipe (TS, pure)

**Files:** Create `src/lib/slots.ts`, `tests/slots.test.ts`; modify `src/lib/guide.ts`
(`guideView` takes `Pick<Recipe, "steps">` instead of `Recipe`), `docs/modules/frontend.md`.

**Interfaces — Consumes:** Task 5, `recipes.ts` (`Recipe`, `Step`, `RecipeName`, `targetFrom`).
**Produces:**
- `type Slot = 1 | 2 | 3`
- `FACTORY_IDS: Record<string, RecipeName>`
- `type SlotContent = { kind: "unread" } | { kind: "user"; id: string; name: string; steps:
  UserStep[]; current: boolean } | { kind: "factory"; name: RecipeName } | { kind: "other" }`
- `slotContent(id: string | null, known: KnownIds, current: UserRecipe[]): SlotContent`
  (`current` = the id is a recipe's present id; otherwise label "(old version)")
- `slotLabel(c: SlotContent): string` — "–", the name, "Strong"/"Balanced"/"Sour",
  "Unknown recipe"
- `assumedSlot(phoneSlot: Slot, brewPressedAtMs: number | null, nowMs: number, picked: Slot): Slot`
  — phone slot if Brew was pressed ≤ 10 min ago, else `picked` (RCP-9)
- `matchSlot(slots: SlotContent[], factory: Record<RecipeName, Recipe>, beforeG: number,
  afterG: number): Slot | null` — unique slot whose first pour target T has `beforeG ≤ T < afterG`
- `guideSteps(c: SlotContent, factory: Record<RecipeName, Recipe>): Step[]` — user steps mapped
  to `Step` (stir → wait), factory → `factory[name].steps`, else `[]`

- [ ] **Step 1: Failing tests:** labels for each kind (incl. old version); `assumedSlot` at
  9:59 and 10:01 after Brew, and with `null`; `matchSlot` — slots user(30), factory Balanced(40),
  user(35): b=29.6/a=30.4 → 1; b=34.8/a=35.3 → 3; b=39.9/a=41 → 2; slots with two 30 g first
  targets → null; `guideSteps` maps stir to wait and returns `[]` for "other"; existing
  `guide.test.ts` still passes.
- [ ] **Step 2–4:** FAIL → implement → PASS, `bun run check`.
- [ ] **Step 5:** Commit `feat: slot contents and running-recipe choice (RCP-9, RCP-10)`.

### Task 7: Brew state, settings and the scale API (TS)

**Files:** Modify `src/lib/settings.ts`, `src/lib/brew.svelte.ts`, `src/lib/scale.ts`,
`tests/settings.test.ts`, `tests/brew.test.ts`, `docs/modules/frontend.md`.

**Interfaces — Consumes:** Tasks 4–6. **Produces:**
- `Settings` gains `phoneSlot: Slot` (default 1) and `pickedSlot: Slot` replacing `recipe`;
  loading an old `recipe` maps strong→1, balanced→2, sour→3 (default 2).
- `type ScaleApi = { upload(slot: number, id: string, stages: Stage[]): Promise<void>;
  readSlots(): Promise<(string | null)[]> }`; `tauriScaleApi` in `scale.ts` (`invoke`).
- `createBrew(storage, now?, api?: ScaleApi | null)`.
- `Brew` fields: `userRecipes`, `knownIds`, `slotIds: (string | null)[]` (3, null = unread),
  `slots` (derived `SlotContent[]`), `upload: { state: "idle" } | { state: "sending"; slot }
  | { state: "ok"; slot } | { state: "failed"; slot; message }`, `brewPressedAtMs`,
  `runningSlot: Slot`, `canUpload` (derived: connected, not pour/wait, not sending).
- Methods: `saveRecipe(r)`, `deleteRecipe(id)`, `sendToSlot(id, slot)`, `brewRecipe(id)` (skips
  the upload when the phone slot already holds that id), `refreshSlots()`, `pickSlot(s)`,
  `setPhoneSlot(s)`. `connectScale` calls `refreshSlots()` on every `connected` status.
- Guide integration: on ready → `runningSlot = assumedSlot(…)`; on the first pour→wait switch
  `matchSlot` may correct it; `view` uses `guideSteps(slots[runningSlot-1], recipes)`; learning
  (LG-4) only when the running slot holds a factory recipe with unknown steps.

- [ ] **Step 1: Failing tests** (fake `ScaleApi` recording calls, controllable promises):
  - `RCP-12 settings`: defaults phoneSlot 1, pickedSlot 2; old `{recipe:"sour"}` → pickedSlot 3;
    invalid slot → default.
  - `RCP-8 canUpload` false when disconnected, during pour/wait, while sending.
  - `sendToSlot` calls `upload` with `toStages`, then `readSlots`; state `ok`; on rejection
    state `failed` with the message, the recipe list unchanged, slots re-read.
  - `brewRecipe` uploads to the phone slot and sets `brewPressedAtMs`; when the slot already
    holds the id it does not upload.
  - `RCP-5` editing a recipe on the scale → new id; old id remembered; slot shows old version.
  - `RCP-9` replay: slots [user 30/…, Balanced, …], Brew pressed, guide ready → pour → switch
    at 30.3 → view title "Pour to …" uses the user recipe's targets.
  - Existing brew/guide/LG tests pass (adjusted for `pickedSlot`).
- [ ] **Step 2–4:** FAIL → implement → PASS, `bun run check`.
- [ ] **Step 5:** Commit `feat: brew state sends recipes and tracks slots (RCP-8, RCP-9, RCP-12)`.

### Task 8: Screens (Svelte)

**Files:** Create `src/components/RecipeList.svelte`, `RecipeEditor.svelte`,
`SlotPicker.svelte`; modify `src/App.svelte` (Brew / Recipes switch at the top, local UI
state), `src/components/GuidePanel.svelte` (selector = slots 1–3 labelled with `slotLabel`;
learned/forget hint only for factory slots), `docs/modules/frontend.md` (screen section, UI-2).

**Interfaces — Consumes:** Task 7's `Brew` fields and methods only (components hold no logic).

- [ ] **Step 1:** RecipeList: each recipe with ratio and "on scale: 1/3" badges, Brew and Edit
  buttons, New (dialog for dose/water, defaults 15/250) and "From factory recipe". Slot contents
  listed under "On the scale". RecipeEditor: name, dose, water, steps with kind, target, seconds,
  add pour/pause, remove, move up/down; live ratio, total time, `validate` messages; Save /
  Cancel; SlotPicker (1/2/3, each showing current content, disabled unless `canUpload` and
  valid) and upload state text. After Brew: "On the scale: press circle, select recipe {n},
  press circle to start."
- [ ] **Step 2:** `bun run check`; `bun run test`; no horizontal scroll at 320 px
  (`POURX_FAKE_SCALE=1 bun run tauri dev`, narrow window) — check by eye.
- [ ] **Step 3:** Commit `feat: recipes screen and editor`.

### Task 9: On the scale (owner)

- [ ] `bun run tauri dev` with the real scale; slots show "Unknown recipe" (the 60 g test,
  id `95d62a0f…`) / Balanced / Sour.
- [ ] Create 15 g → 250 g from the template, press **Brew** → upload OK, slot 1 shows it.
- [ ] Brew it in light-guide mode, recipe 1: light red at 30 g and 150 g, done at 250 g; the
  app's guide panel shows "Pour to 30 g", "Wait 0:30", "Pour to 150 g", … Record the result in
  `docs/protocol/commands.md`. Commit.
