# Scale commands (from the official Android app, decoded 2026-11-26)

Source: static analysis of the discontinued PourX Android app (`com.abilliant.pourxapp`, Unity
IL2CPP, signer `O=friendtrol`, cert SHA-256 `65:9C:3C:C8:…:DC:3C`) with Il2CppDumper and
llvm-objdump, for interoperability. The app was only read, never installed or run. **Nothing in
this file has been sent to the scale yet** — every command below is unverified on hardware.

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
| `0c 06 03` + 1 byte | light-ring brightness (`SetLight`); levels seen: `20 45 6a 8f d9 ff` (steps of 37) |
| `0e 32` / `0e c8` | weight notification interval 50 ms / 200 ms ("setting timescope 50ms") |
| `0f 02 01 00 02 00 00 00 04 05` | "no guide": the app guides instead of the scale (`SendNoGuideState`, `BrewingPage1.SetConnectState`) |
| `0f 01 04 01 02 01 00 02 00 00 00 04 05` | sent when the app leaves its guided brewing page (`BrewingGuidePage.LeavePage`) — probably returns guiding to the scale |
| `06` | first step of a recipe upload (after `0e 32`); reply checked for `06` |
| `01 ?? <slot>` | next step of a recipe upload; slot index — **not fully decoded** |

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

Still to decode: how the app's recipe steps become stages (`Utils.ChangeStepListToStageList`,
e.g. per-pour vs cumulative weight, added start/end stages), the replies the scale sends during
upload, and the exact slot-selection command.

## Built-in recipes (archived pourxlab.com/pourx-recipes, 2020-11-29)

All 20 g coffee, 300 ml water, 92 °C. Per-pour amounts and target times:

- **Balanced** (matches our captures): pour 40/10 s · bloom 30 s · pour 140/45 s · stop 5 s · pour 120/20 s
- **Sour**: pour 40/10 s · bloom 30 s · then 30/5 s, 30/5 s, 30/5 s, 40/10 s, 40/10 s, 90/20 s with stops of 5, 10, 10, 10, 10 s
- **Full bodied (Strong)**: pour 40/10 s · bloom 30 s · pour 80/15 s · stop 10 s · pour 60/10 s · stop 10 s · pour 60/10 s · stop 15 s · pour 60/10 s
