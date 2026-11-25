# Frontend (`src/`)

Svelte 5 (runes) + TypeScript. Brew logic is pure TypeScript in `src/lib/`, tested by Vitest
in `tests/`; components only display and forward clicks. Types for data from Rust
(`Reading`, `Trend`, `Status`, `ReadingEvent`) are generated into `src/lib/types/` by ts-rs.

## Brew logic (`src/lib/`)

| File | Does |
|---|---|
| `tare.ts` | `net(raw, offset)` |
| `timer.ts` | `Timer`, `idle`, `start`, `stop`, `reset`, `elapsedMs` — pure, timestamp-based |
| `flow.ts` | `flowRate(samples, now)`, `FLOW_WINDOW_MS` |
| `autostart.ts` | `shouldAutoStart(armed, timer, netG, trend)`, `AUTOSTART_THRESHOLD_G` |
| `ratio.ts` | `targetWater(dose, ratio)`, `progress(netG, target)` |
| `settings.ts` | `Settings`, `DEFAULTS`, `load(storage)`, `save(storage, s)` (key `pourx.settings`) |

## Requirements

- **BRW-1** Tare sets the offset to the current raw weight; displayed weight = raw − offset,
  rounded to 0.1 g. Clearing tare sets the offset to 0.
- **BRW-2** Timer: start, stop (keeps elapsed time), reset (to 0, stopped). Elapsed time comes
  from timestamps, not from counting ticks. Starting a running timer or stopping a stopped one
  changes nothing.
- **BRW-3** Flow rate (g/s) is the least-squares slope of net weight over samples with
  `now − 2000 ms < t ≤ now`; `null` with fewer than 2 samples, a span under 300 ms, or all
  samples at one timestamp. Negative while weight falls.
- **BRW-4** Auto-start: when armed and the timer is at a fresh 0:00 (stopped, nothing
  accumulated), it starts on the first reading with net weight ≥ 1.0 g and trend `rising`.
  A paused timer (stopped with time on it) never auto-starts. Reset re-arms it.
- **BRW-5** Target water = dose × ratio (rounded to 0.1 g); progress = net weight ÷ target, a
  plain number, never below 0. `null` when dose or ratio is missing, not finite, or ≤ 0.
- **BRW-6** Dose, ratio and auto-start are remembered in `localStorage`. Missing, unreadable or
  invalid values fall back to the defaults (dose 15 g, ratio 16, auto-start on) field by field;
  a storage that throws never breaks the app.
