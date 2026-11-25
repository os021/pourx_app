# Protocol (`src-tauri/src/protocol.rs`)

Decodes the notification the PourX Oura (PX0001) sends on characteristic
`ae810003-15a2-414b-9f8f-8097cc3870b6` (service `ae811822-15a2-414b-9f8f-8097cc3870b6`),
about 5 times a second. Decoded from `docs/protocol/capture-2026-11-25.txt`, where an
iPhone 15 in a case read 182.0 g.

| Byte | Meaning |
|---|---|
| 0 | `ff` plain scale, `00` smart mode → `smart_mode` |
| 1 | `00` steady, `10` rising, `20` falling, anything else `unknown` → `trend` |
| 2–4 | `ff ff ff` in plain mode, `00 00 00` in smart mode; meaning unknown, ignored |
| 5–7 | Weight, signed 24-bit little-endian, 0.1 g units → `weight_g` |

## Requirements

- **PRO-1** An 8-byte notification decodes to `Reading { weight_g, trend, smart_mode }`.
- **PRO-2** Weight is signed: `e5 fa ff` → −130.7 g; `1c 07 00` → 182.0 g.
- **PRO-3** A payload that is not exactly 8 bytes is `DecodeError::Length(n)`, never a panic.
- **PRO-4** Unknown trend bytes (`30` was seen once) decode as `Trend::Unknown`.

`Reading` and `Trend` are exported to `src/lib/types/` by ts-rs.

## Not yet known

- `ae810001` (write + notify) and `ae810002` (write without response) are probably the
  command channel (tare, light ring, recipes). Nothing has been seen on them; the app does
  not write to them.
