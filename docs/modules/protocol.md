# Protocol (`src-tauri/src/protocol.rs`)

Decodes the notification (and encodes recipe uploads and slot reads, see below) the PourX Oura (PX0001) sends on characteristic
`ae810003-15a2-414b-9f8f-8097cc3870b6` (service `ae811822-15a2-414b-9f8f-8097cc3870b6`),
about 5 times a second. Decoded from `docs/protocol/capture-2026-11-25.txt`, where an
iPhone 15 in a case read 182.0 g.

| Byte | Plain mode | Light-guide mode |
|---|---|---|
| 0 | `ff` | high nibble = stage (0-based), low nibble = step: `0` ready, `9` pour, `2` wait, `4` done → `guide.stage`, `guide.step` |
| 1 | high nibble = trend: `0` steady, `1` rising, `2` falling, else `unknown` → `trend` | same, plus low nibble = pace: `0` ok, `1` faster (blinking green), `2` slower (pulsing green) → `guide.pace` |
| 2–4 | `ff ff ff` | the scale's brew timer, unsigned 24-bit LE, 0.1 s → `guide.timer_ms`; starts at the first pour, freezes at done |
| 5–7 | weight, signed 24-bit little-endian, 0.1 g → `weight_g` | same (the scale tares itself when the cup is placed) |

Light-guide captures: `docs/protocol/capture-2026-11-2*-lgm-*.txt`. See `docs/light-guide.md`
for the Balanced recipe and the step sequence.

## Requirements

- **PRO-1** An 8-byte notification decodes to `Reading { weight_g, trend, smart_mode }`.
- **PRO-2** Weight is signed: `e5 fa ff` → −130.7 g; `1c 07 00` → 182.0 g.
- **PRO-3** A payload that is not exactly 8 bytes is `DecodeError::Length(n)`, never a panic.
- **PRO-4** Unknown trend nibbles (`3` was seen once) decode as `Trend::Unknown`.
- **LG-1** Byte 0 ≠ `ff` → `guide: Some(Guide { stage, step, timer_ms, pace })`; `ff` → `None`.
  Unknown step or pace nibbles → `Unknown`. `smart_mode` = `guide.is_some()`.
- **LG-2** Trend is the high nibble of byte 1 in both modes.

`Reading`, `Trend`, `Guide`, `GuideStep` and `Pace` are exported to `src/lib/types/` by ts-rs.

## Writing recipes (RCP-5, 6, 10, 11)

`protocol.rs` also builds the bytes the app writes to the scale: CTL = `ae810001`, PKG = `ae810002`.
Verified on the scale 2026-12-04 (`docs/protocol/commands.md`). It is pure: `scale.rs` sends
the packets and checks each reply against `Packet.expect` (the OK-reply prefix).

- **RCP-5** `RecipeId` is 16 bytes; `id_to_hex` / `id_from_hex` convert to 32 hex characters
  (either case accepted; anything else is `Err`).
- **RCP-6** `encode_upload(slot 0-3, id, stages)` gives, in order: CTL `0e 32`, `06`, `01 00 <slot>`;
  PKG `00 00 10 <id>`, `00 01 01 <n>`, then per stage `01 <i> 08 <kind> 00 <time> <weight>`
  (kind: start 0, pour 1, wait 2, stir 3; time and weight are `round(x*10)` as u24 little-endian,
  round half away from zero); CTL `0e c8`, `08 00`, `0f 01 02 00 00 04 04`. `Err` for a slot above 3,
  fewer than 2 or more than 16 stages, a first stage that is not `Start`, a `Start` later on, time or
  weight that decreases, negative or non-finite values, or tenths of 2^24 or more.
- **RCP-10** `encode_read_slot(slot)` is CTL `07 00 <slot> 00 00`, expecting `60 07 00`;
  `parse_slot_id` reads `60 07 00` + 16 bytes, anything else is `None`.
- **RCP-11** `is_allowed(char, bytes)` is true only for the bytes above (and the slot read),
  on the right characteristic. Everything else (brightness, calibration, DFU) is refused.

`Stage` and `StageKind` are exported to `src/lib/types/` by ts-rs.

## Not yet known

- Only the commands listed under "Writing recipes" are known and written (see
  `docs/protocol/commands.md`); the app writes nothing else to `ae810001` / `ae810002`. Tare, the
  light ring and brightness stay unwritten.
