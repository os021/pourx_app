# PourX

A companion app for the PourX Oura coffee scale (model PX0001), replacing the discontinued
official app. One codebase runs on Linux and iPhone (Tauri 2 + Svelte 5).

It shows the live weight from the scale, tare, a brew timer (starts by itself when you start
pouring), the flow rate (g/s) with a graph, and the brew ratio with target water and progress.
It writes recipes to the scale, only through the verified upload and slot-read commands (see
`recipe-editor.md`).

## Run on Linux

```sh
bun install
bun run tauri dev                      # with the scale (wake it with the square button)
POURX_FAKE_SCALE=1 bun run tauri dev   # without the scale: replays a recorded session
bun run tauri build                    # release: binary, .deb, .rpm and AppImage
```

## Run on iPhone

See `ios.md` (needs the Mac with Xcode).

## Documents

- `design.md` — what the app is for, goals, the scale's protocol, the design
- `architecture.md` — the parts and their boundaries
- `modules/` — one document per module, with its requirement IDs
  (`protocol.md` PRO-*, `scale.md` SCL-*, `frontend.md` BRW-* and UI-*)
- `ios.md` — building and installing on the iPhone
- `protocol/` — raw Bluetooth captures from the scale
- `plans/` — implementation plans

## The scale's protocol, in short

Notifications on `ae810003-15a2-414b-9f8f-8097cc3870b6`, 8 bytes, about 5 per second: byte 0
mode (`ff` plain, `00` smart), byte 1 trend (`10` rising, `20` falling, `00` steady), bytes 5–7
the weight as a signed 24-bit little-endian number of 0.1 g. Details in `modules/protocol.md`.
