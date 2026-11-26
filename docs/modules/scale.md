# Scale (`src-tauri/src/scale.rs`, `blec_link.rs`, `replay.rs`)

Keeps the scale connected and forwards decoded readings to the app.

`run(link, sink, clock)` loops forever over one *session*: **Scanning** → `link.find` (10 s
scans, repeated until the scale is seen) → **Connecting** → `link.connect` → **Connected** →
each `LinkEvent::Data` is decoded and sent to the sink as a `ReadingEvent` → on
`LinkEvent::Disconnected` (or the link dropping its sender) **Disconnected**. Between sessions
it waits the backoff. An error from `find` or `connect` becomes **Error { message }**, then the
backoff, then a new session.

- `ScaleLink` — how the scale is reached. `BlecLink` is real Bluetooth; `ReplayLink` plays
  `tests/fixtures/capture.txt`.
- `Sink` — where statuses and readings go. In the app, Tauri events; in tests, a recorder.
- `Status` and `ReadingEvent` are exported to `src/lib/types/` by ts-rs.

## Requirements

- **SCL-1** Scans until a device named `POURX` is found, then connects and subscribes. A scan
  that times out just scans again (status stays `Scanning`).
- **SCL-2** Each valid notification becomes `ReadingEvent { t_ms, reading }`, where `t_ms` is
  milliseconds since the app started (monotonic). Invalid ones are dropped and logged; the
  connection stays up.
- **SCL-3** After a disconnect: `Disconnected`, then back to scanning, forever. Backoff 1 s,
  doubling to at most 10 s, reset after each successful connect.
- **SCL-4** Bluetooth errors (adapter off, permission denied, connect failure) become
  `Error { message }` and a retry; they never end the supervisor.
- **SCL-5** `POURX_FAKE_SCALE=1` replays the bundled plain-mode capture; `POURX_FAKE_SCALE=lgm` (LG-8) replays a complete Balanced light-guide brew at its recorded timing, looping
  (3 s gap), instead of using Bluetooth. The Bluetooth plugin is not registered in that mode.

## Bluetooth (`blec_link.rs`)

- `find`: calls `check_permissions(true)` (asks on Android; always true on Linux and iOS),
  then waits for the adapter to be on (`adapter_ready`): `Off` → `"Bluetooth is off"`; still
  `Unknown` after about 1 s → `"Bluetooth is unavailable or not allowed…"`. iOS reports a denied
  permission as `Unknown`, and without this check its scans would silently find nothing forever.
  Then it scans with `ScanFilter::Service(0x181d)` (the scale advertises the standard Weight
  Scale service), returns the first device named `POURX` (`pick_scale`), and stops the scan.
- `connect` (`link_up`): connects with a disconnect handler that sends
  `LinkEvent::Disconnected`, then subscribes to `ae810003` in service `ae811822…`. If the
  subscribe fails it disconnects before returning the error: a scale left connected stops
  advertising, and the next scan would never find it. Never writes to the scale.

## Tauri wiring (`lib.rs`)

- Events: `scale://status` (payload `Status`) and `scale://reading` (payload `ReadingEvent`).
- Command: `get_status() -> Status`, the last status sent.
- Logging: `env_logger`, default `info`; `RUST_LOG=pourx=debug` logs every reading.
