# Scale commands (from the official Android app, decoded 2026-11-26)

Source: static analysis of the discontinued PourX Android app (`com.abilliant.pourxapp`, Unity
IL2CPP, signer `O=friendtrol`, cert SHA-256 `65:9C:3C:C8:…:DC:3C`) with Il2CppDumper and
llvm-objdump, for interoperability. The app was only read, never installed or run. **Nothing in
this file had been sent to the scale before 2026-11-26**; verified commands are marked ✅.

## Replies (verified 2026-11-26)

Replies arrive as notifications on CTL: `60 <command> <status> <echo…>`, status `00` = OK.
Example: `0c 06 00` → `60 0c 00 06 00 ff` (brightness byte `ff`).

## Characteristics (service `AE811822-15A2-414B-9F8F-8097CC3870B6`)

| UUID | App name | Use |
|---|---|---|
| `AE810001-…` | write characteristic ("CTL") | commands; replies arrive as notifications on the same characteristic |
| `AE810002-…` | recipe package ("PKG") | recipe stage packets |
| `AE810003-…` | read characteristic | weight / light-guide stream (see `modules/protocol.md`) |

Commands are written exactly as built — no header, length or checksum is added. Before a
command the app subscribes to CTL notifications and waits 200 ms; it retries if no reply comes.

## Commands on CTL (`AE810001`)

| Bytes | Meaning (app method) |
|---|---|
| `0c 03 03` + 8 bytes per level | beep volume (`SetVolum`) |
| `0c 04 03` + name | device name (`OnDeviceNameChange`) |
| `0c 05 03 32 01 20 45 41 53 59 20` | guide tolerance **Easy** (`SendOrder(0)`; ends in ASCII `"EASY "`, the display text) |
| `0c 05 03 20 01 20 50 72 ef 20 20` | guide tolerance **Pro** (`SendOrder(1)`) |
| `0c 06 03` + 1 byte | ✅ light-ring brightness (`SetLight`); levels `20 45 6a 8f d9 ff`. Tested: `ff` → `20` → `ff`, each acknowledged `60 0c 00 06 03 <level>`; the lit ring changes immediately (seen by the owner) |
| `0e 32` / `0e c8` | weight notification interval 50 ms / 200 ms ("setting timescope 50ms") |
| `0f 01 04 01 01 01 00 01 00 00 01 03 01` | ✅ app-guided brewing ("send No guide cmd" in the app): reply `60 0f 00 00 00 00 00`; the stream then shows byte 0 = `f8` (waiting) and `fd` once pouring starts (scale timer runs, bytes 2–4); **no recipe stages, the ring does not follow an uploaded recipe**. Tested 2026-11-26 |
| `0f 01 04 01 02 01 00 02 00 00 00 04 05` | ✅ leave app-guided brewing: reply `60 0f 00 00 00 00 00`, scale returns to plain mode (`ff`). Tested 2026-11-26 |
| `0f 02 01 00 02 00 00 00 04 05` | "no guide": the app guides instead of the scale (`SendNoGuideState`, `BrewingPage1.SetConnectState`) |
| `07 00 <slot> 00 00` | read which recipe is in slot 1–3 (sent at connect; the app skips uploading unchanged slots) |
| `0c <setting> 00` | ✅ (brightness) **read** a setting; the reply carries the value at byte 5. `03` volume, `06` brightness, `07` auto power-off |

Settings follow `0c <setting> <op> [value…]` with op `00` = read, `03` = write. Brightness levels
0–5 are the bytes `20 45 6a 8f d9 ff` (the manual's 6 levels); reading maps a byte to the first
level it is ≤ to.

## Recipe upload

Slots `1`–`3` are the scale's three star recipes; slot `0` is a temporary "brew now" slot the app
used when starting a brew from the phone (`BrewingGuidePage.UploadRecipeToScaler`, which then
sends `0f 01 04 01 01 01 00 01 00 00 01 03 01`). Each step waits for a reply on CTL:

1. CTL `0e 32` — readings every 50 ms during the upload
2. CTL `06` — reply must have byte 1 = `06`, byte 2 = `00`
3. CTL `01 00 <slot>` — reply byte 1 = `01`, byte 2 = `00`
4. PKG `00 00 10` + the recipe's 16-byte UUID — reply byte 1 = `02`, byte 2 = `00`
4b. PKG `00 01 01 <n>` — number of stage packets that follow, **including** the start stage
   (`setRecipe` closure `b__3` "HashCallback" → `BitConverter.GetBytes(StageList.Count)[0]`);
   reply byte 1 = `02`. Packets on PKG are `<kind> <index> <length> <data>`: `00 00 10` id,
   `00 01 01` count, `01 <i> 08` stage. Missing from our first two tests (2026-11-26, 2026-12-04),
   which is the likely reason `08 00` answered `07`.
5. PKG one stage packet per stage (below), index 0, 1, 2… — each acknowledged with `02 00`
6. CTL `0e c8` — readings back to every 200 ms
7. CTL `08 00` — finish; the app does not check this reply
8. CTL `0f 01 02 00 00 04 04` — sent once after the whole upload (`BLEManager.UploadRecipe`
   / `UploadRecipeAfterDelete` completion callback → `SendControlPointOrder`, logged as
   "ProcessCoro Completed"). Star-slot uploads (`RunUploadAllStarRecipe` → `StartUploadRecipe(index_p,
   index_r, recipe_p, recipe_r)`) call `setRecipe` (steps 1–7) twice, then this once.

2026-12-04: a slot-1 upload without step 4b was acknowledged packet by packet but **not stored**
(`08 00` → `60 08 07`, slot read-back unchanged, every recipe still switched at 40 g).

✅ 2026-12-04, slot 1, full sequence 1–8 with steps `p10:30,b10,p15:30` (4 stages): count packet
→ `60 02 00 00 01 01`, `08 00` → **`60 08 00`**, `0f 01 02 00 00 04 04` → `60 0f 00 00 00`, and
`07 00 01 00 00` → `60 07 00` + our id. So `08` status `07` = upload incomplete. Confirmed on the scale by the owner: light-guide
recipe **1** now turns red at 30 g (slot 1 = recipe 1 on the scale).

✅ 2026-12-04, slot 0 + start: full upload to slot 0 (`08 00` → `60 08 00`), then
`0f 01 04 01 01 01 00 01 00 00 01 03 01` → `60 0f 00…`. The scale went `f8` → `fd` (timer runs
from the first pour) but the ring **stayed pulsing white** (the manual's "recording") — no
green/red, no stages in the stream. **The app cannot make the scale guide by a recipe it picks**;
in this mode the phone guides. Leave command → `60 0f 00…`, back to plain mode (`ff`). Original slot ids
before the test: slot 1 `02 00…00`, slot 2 `01 00…00`, slot 3 `03 00…00`.

✅ Tested 2026-11-26 on slot 0 with a 3-step 60 g recipe: every step answered `60 <cmd> 00`, each
stage packet was echoed (`60 02 00 01 <index> 08`), the UUID packet `60 02 00 00 00 10`, and
`08 00` answered `60 08 07` (meaning unknown). In app-guided mode the scale did not guide by
the slot-0 recipe (see `0f 01 04 01 01 …` above).

The stage list is a start stage (type 0, 0 s, 0 g) followed by the recipe's steps with
**cumulative** time and **cumulative poured weight** (`Utils.ChangeStepListToStageList`: time
always accumulates, weight only for pour steps). For Balanced: (pour 10 s 40 g), (bloom 40 s
40 g), (pour 85 s 180 g), (wait 90 s 180 g), (pour 110 s 300 g). There is no stage type for a
plain wait; the website's "stop" steps are presumably bloom/"Steaming" (`2`).

Not found in the app: any command that sets the light ring's **colour**. The scale drives the
colours itself from the recipe; the app only sets brightness, tolerance and guide on/off.

Calibration (`CalibrationPage`) also writes to CTL — deliberately **not** decoded or used.

## Recipe stage packet on PKG (`AE810002`), 11 bytes (`Utils.StageToByteCmd(index, stage)`)

| Offset | Bytes | Content |
|---|---|---|
| 0 | `01` | marker |
| 1 | index | stage number |
| 2 | `08` | length of what follows |
| 3 | type | `1` pour, `2` bloom ("Steaming"), `3` stir, `4` end; anything else → `0` |
| 4 | `00` | |
| 5–7 | time × 10 | unsigned 24-bit LE, 0.1 s |
| 8–10 | weight × 10 | unsigned 24-bit LE, 0.1 g |

Still unknown: the exact structure of the `0f …`
guide-state commands (replayed as-is).

## Built-in recipes (archived pourxlab.com/pourx-recipes, 2020-11-29)

All 20 g coffee, 300 ml water, 92 °C. Per-pour amounts and target times:

- **Balanced** (matches our captures): pour 40/10 s · bloom 30 s · pour 140/45 s · stop 5 s · pour 120/20 s
- **Sour**: pour 40/10 s · bloom 30 s · then 30/5 s, 30/5 s, 30/5 s, 40/10 s, 40/10 s, 90/20 s with stops of 5, 10, 10, 10, 10 s
- **Full bodied (Strong)**: pour 40/10 s · bloom 30 s · pour 80/15 s · stop 10 s · pour 60/10 s · stop 10 s · pour 60/10 s · stop 15 s · pour 60/10 s

✅ 2026-12-04, app (branch `feature/recipe-editor`): the owner tested the recipe editor on the
scale — upload from the app and brewing it in light-guide mode work ("It works").
