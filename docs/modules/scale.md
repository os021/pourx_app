# Scale (`src-tauri/src/scale.rs`, `blec_link.rs`, `replay.rs`)

Keeps the scale connected, forwards decoded readings to the app, and runs recipe uploads and
slot reads over the live connection.

`run(link, sink, clock, requests)` loops forever over one *session*: **Scanning** → `link.find` (10 s
scans, repeated until the scale is seen) → **Connecting** → `link.connect` → **Connected** →
each `LinkEvent::Data` is decoded and sent to the sink as a `ReadingEvent` → on
`LinkEvent::Disconnected` (or the link dropping its sender) **Disconnected**. Between sessions
it waits the backoff. An error from `find` or `connect` becomes **Error { message }**, then the
backoff, then a new session.

**Architecture change (recipe editor):** the supervisor used to only listen. It now also
writes to the scale, but only to run a `Request`, and only packets that pass
`protocol::is_allowed` (RCP-11); anything else is refused before it reaches the link. Writes
go through `ScaleLink::write`; the scale's replies come back on the session's event channel as
`LinkEvent::Reply`, so readings and replies share one ordered stream and one owner.

- `ScaleLink` — how the scale is reached: `find`, `connect` (events on a channel: `Data`,
  `Reply`, `Disconnected`) and `write(address, char, bytes)`. `BlecLink` is real Bluetooth;
  `ReplayLink` plays `tests/fixtures/capture.txt`.
- `Request` — sent by the app on an `mpsc` channel (capacity 4) and answered on a `oneshot`:
  `Upload { slot, id, stages, done }` → `Result<(), String>`, `ReadSlots { done }` →
  `Result<[Option<RecipeId>; 3], String>` (slots 1-3). Requests run one at a time, in order.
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

## Requests (RCP-7, RCP-8, RCP-10)

- While connected, the session loop `select!`s over link events and requests. Outside a
  session (scanning, connecting, backoff) every request is answered `"Not connected"` at once.
- `exchange(packet)`: first handles events already waiting (readings forwarded, replies
  logged and dropped, so an earlier reply is never taken as this write's answer), refuses
  bytes that are not allow-listed, writes (a write that does not complete within
  `REPLY_TIMEOUT` fails like a missing reply, late-reply grace included), then waits up to
  `REPLY_TIMEOUT` (3 s) for a `Reply`. Every `Data` that arrives meanwhile is decoded and sent
  to the sink exactly as in the normal loop (readings keep flowing during an upload). A reply
  not starting with the packet's `expect` fails with `"<step>: scale answered 60 02 07"`; no
  reply fails with `"<step>: the scale did not answer"`, but only after listening up to
  `LATE_REPLY_GRACE` (2 s) more for the late reply and dropping it (readings still forwarded).
  A read-slot reply does not name its slot, so a late one taken by the next read would report
  the wrong slot's id. Steps are named `fast readings`,
  `reset`, `select slot`, `recipe id`, `stage count`, `stage <i>`, `slow readings`, `commit`,
  `finish`, `read slot <s>`. `Disconnected` fails the exchange; the request is answered
  `"The scale disconnected"` and the session ends (status `Disconnected`, then scanning).
- A `Reply` that arrives while nothing waits for one is logged and dropped.
- **Upload (RCP-7, RCP-8):** refused with `"The scale is brewing"` if the last decoded
  reading is in light-guide mode with a step other than `ready` or `done` (`pour`, `wait`, or
  `unknown`, which is how a stir stage decodes); plain mode allows. Otherwise the packets of `encode_upload` run in
  order, stopping at the first failure (no retries: a resent PKG packet could be stored
  twice). After a failure past the first packet it sends `0e c8` (best effort: readings back
  to 200 ms). Then, success or failure (unless disconnected), it reads the slot back. The
  answer is the step's error after a failure; after a full sequence `Ok(())` only if the slot
  holds the new id, else `"The scale did not store the recipe"`.
- **ReadSlots (RCP-10):** three `encode_read_slot` exchanges (slots 1, 2, 3).

## Fake scale (`replay.rs`, `FakeScale`)

- A test double that answers write commands like the real scale (RCP-7): CTL `60 <cmd> 00`,
  slot read `60 07 00` + id, PKG `60 02 00` + first 3 bytes. Factory slots: 0 zeros, 1 `02…`,
  2 `01…`, 3 `03…`. `08 00` stores the pending id into the selected slot only if the count
  packet and all stage packets arrived, else `60 08 07`. `06` and `01 00 s` reset the pending
  upload. `fail_at` / `silent_at` (0-based write number) give status `07` / no reply.
  A failed command (status `07`) changes nothing.
- `ReplayLink` answers writes with one `FakeScale` (shared across sessions), sending the reply
  as `LinkEvent::Reply` on the current session's channel, so uploads work with
  `POURX_FAKE_SCALE`.

## Bluetooth (`blec_link.rs`)

- `find`: calls `check_permissions(true)` (asks on Android; always true on Linux and iOS),
  then waits for the adapter to be on (`adapter_ready`): `Off` → `"Bluetooth is off"`; still
  `Unknown` after about 1 s → `"Bluetooth is unavailable or not allowed…"`. iOS reports a denied
  permission as `Unknown`, and without this check its scans would silently find nothing forever.
  Then it scans with `ScanFilter::Service(0x181d)` (the scale advertises the standard Weight
  Scale service), returns the first device named `POURX` (`pick_scale`), and stops the scan.
- `connect` (`link_up`): connects with a disconnect handler that sends `LinkEvent::Disconnected`,
  then subscribes to `ae810003` (weight, becomes `Data`) and then CTL `ae810001` (replies,
  becomes `Reply`) in service `ae811822…`. Each session's closures capture that session's own
  sender, so a stale session never receives replies. If either subscribe fails it disconnects
  before returning the error: a scale left connected stops advertising, and the next scan would
  never find it.
- `write` sends to the characteristic by `Char`: CTL `ae810001` with response, PKG `ae810002`
  without response. Only the supervisor's allow-listed packets reach it.
- `lib.rs` exposes the `upload_recipe(slot, id, stages)` and `read_slots()` commands, which send a
  `Request` and await its `oneshot` (`"Scale stopped"` if the supervisor dropped it).

## Tauri wiring (`lib.rs`)

- Events: `scale://status` (payload `Status`) and `scale://reading` (payload `ReadingEvent`).
- Commands: `get_status() -> Status`, the last status sent; `upload_recipe(slot, id, stages)` and
  `read_slots()` (see Bluetooth below).
- Managed state `ScaleRequests(mpsc::Sender<Request>)`: the sending end of the supervisor's
  request channel (capacity 4), used by `upload_recipe` and `read_slots`.
- Logging: `env_logger`, default `info`; `RUST_LOG=pourx=debug` logs every reading.
