# PourX — design

Approved by the owner on 2026-11-25.

## Intent

The official PourX app for the PourX Oura coffee scale (model PX0001) is discontinued, and
no third-party app exists. This app replaces it as a brewing companion: put the cup on the
scale, pour, and watch weight, time and flow live. One codebase runs on the owner's Linux
machine (Omarchy / Arch) and on their iPhone (built on their Mac).

## Goals

- Connect to the scale over Bluetooth LE, and reconnect on its own when the scale sleeps,
  wakes, or goes out of range.
- Show the live weight, about 5 updates a second, with 0.1 g resolution.
- Tare from the app.
- Brew timer: start/stop/reset by hand, or start automatically when the weight starts rising.
- Live flow rate (g/s), as a number and a graph over the brew.
- Brew ratio: coffee dose and ratio (e.g. 1:16) give target water weight and progress.
- Phone-first layout that also works in a desktop window.

## Non-goals (for now)

- Recipes, brew history, accounts, sync.
- Controlling the scale's light ring or "smart" mode.
- Android, Windows, macOS desktop (not ruled out by the stack, but not built or tested).

## Anti-goals

- Never touch the scale's Nordic DFU (firmware update) service `fe59` /
  `8ec90004-f315-4f60-9fb8-838830daea50`. Bricking the scale makes this a failure.
- Never write unknown bytes to the scale from the app. Commands are only sent once they
  have been decoded and tested deliberately.

## Constraints

- Neither WebKitGTK (Linux) nor WKWebView (iOS) has Web Bluetooth, so all Bluetooth runs in
  Rust, through `tauri-plugin-blec` (btleplug: BlueZ on Linux, CoreBluetooth on iOS).
- iOS builds need the owner's Mac with Xcode and an Apple ID. The Linux version is built and
  tested on this machine; the iOS project is set up here and built on the Mac from written
  steps.
- iOS requires a Bluetooth usage description (`NSBluetoothAlwaysUsageDescription`).
- Follow the owner's conventions from `~/Code/rust/stock_analysis`: Bun, TypeScript, `docs/`
  as the specification with requirement IDs named in tests, test first, clippy and fmt, and the
  Linux/Arch fixes (`GDK_BACKEND=x11` + `GDK_SCALE=1`; `NO_STRIP=1 APPIMAGE_EXTRACT_AND_RUN=1`).

## Approaches considered

- **Tauri 2 + Svelte 5 (chosen by the owner).** One codebase for Linux and iOS; Svelte updates
  only what changes, which suits a 5 Hz readout on a phone; less code than React, which the
  owner did not want.
- **Web app with Web Bluetooth.** Simplest, but iPhone Safari has no Web Bluetooth, so it
  fails the iPhone goal.
- **Native Qt desktop app.** Fits Omarchy, but no iPhone.
- Frontends weighed for Tauri: SolidJS (JSX, too close to React), Vue 3 (fine, slightly
  heavier), plain HTML/JS (gets messy with timer, graph and settings). Svelte chosen.

## The scale's protocol (decoded 2026-11-25)

From a live capture (`docs/protocol/capture-2026-11-25.txt`) with an iPhone 15 in a case,
which read 182.0 g.

- Advertises as `POURX`, service UUIDs `181d` and `3053`. Example address
  `FE:8B:A0:58:55:60` (the owner's unit; match on name, not address).
- Custom service `ae811822-15a2-414b-9f8f-8097cc3870b6`:
  - `ae810001-…` write + notify — silent so far; probably commands/replies. Not used yet.
  - `ae810002-…` write without response — not used yet.
  - `ae810003-…` read + notify — **status/weight**, 8 bytes, about 5 per second:

| Byte | Meaning |
|---|---|
| 0 | Mode: `ff` = plain scale, `00` = smart mode (round button, glowing ring) |
| 1 | Trend: `10` rising, `20` falling, `00` steady (`30` seen once, meaning unknown) |
| 2–4 | `ff ff ff` in plain mode, `00 00 00` in smart mode; meaning unknown |
| 5–7 | Weight, signed 24-bit little-endian, in 0.1 g (e.g. `1c 07 00` = 182.0 g; `e5 fa ff` = −130.7 g) |

- The square button turns the scale on and tares it; tares show up as the weight returning to 0.
- The scale disconnected after about 110 s in the capture (probably auto-sleep).

## Design

**Rust (`src-tauri`)**
- `protocol` — pure decoder: 8 bytes → `Reading { weight_g, trend, smart_mode }`; rejects
  wrong lengths. Tested against the real capture.
- `scale` — finds the scale by name `POURX`, connects, subscribes to `ae810003`, sends each
  decoded reading to the frontend as an event, reports connection state
  (scanning / connected / disconnected), and keeps retrying after a disconnect.
- `commands` — thin Tauri command layer, no logic.
- Bluetooth goes behind a small trait so the logic can be tested without a scale, plus a
  fake scale that replays the capture (for tests and for running the UI with no scale).

**Svelte 5 + TypeScript (`src`)**
- Pure, tested logic modules: software tare (offset), timer state, flow rate (smoothed g/s over
  a short window), auto-start (weight rising past a small threshold), ratio and target.
- Screen:

```
 ● Connected                      [Tare]
 ┌──────────────────────────────────────┐
 │              248.6 g                 │
 │        02:41        3.2 g/s          │
 └──────────────────────────────────────┘
  Coffee 15.0 g   Ratio 1:16   Target 240 g
  [███████████████████████████░░] 104%
  flow ▁▂▅▇▆▅▄▄▃▂▁   (live graph, g/s)
        [ Start / Stop ]   [ Reset ]
```

- Tare is done in software (offset in the app). The scale's own square button keeps working.
  Hardware tare via `ae810001`/`ae810002` is a later, careful step.

## Verification

- Rust: decoder and reconnection logic unit-tested; the capture replays through the decoder
  with the expected weights.
- Frontend: logic modules unit-tested.
- Linux: run the app against the owner's scale.
- iOS: project generated here; build steps for the Mac in `docs/ios.md`.

## Left to the builder

Exact smoothing window and auto-start threshold, graph rendering (SVG or canvas), styling,
how dose and ratio are remembered between launches, file layout inside `src/`.
