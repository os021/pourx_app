# Architecture

```
 scale ──BLE notify ae810003──▶ BlecLink ─┐
                                          ├─ LinkEvent ─▶ scale::run ─▶ Sink (lib.rs)
 capture file ───────────────▶ ReplayLink ┘   (decode,        │  emits scale://status
                                               reconnect)     │        scale://reading
                                                              ▼
                                         src/lib/scale.ts (listen) ─▶ brew.svelte.ts
                                                                         │ uses tare/timer/
                                                                         │ flow/autostart/
                                                                         ▼ ratio/settings
                                                                    components

 recipe editor ─invoke─▶ lib.rs commands ─Request─▶ scale::run ─▶ link.write ─▶ scale
 (upload_recipe, read_slots)  (mpsc, oneshot reply)       (allow-list, ack)  (CTL / PKG)
```

- **Rust owns Bluetooth.** Neither WebKitGTK nor WKWebView has Web Bluetooth.
  `tauri-plugin-blec` (btleplug) covers BlueZ on Linux and CoreBluetooth on iOS.
- **`scale::run` is written against `ScaleLink`**, so reconnect logic is tested with a fake link
  and the app can run without a scale on `ReplayLink`.
- **The frontend owns brew state.** Rust only reports readings and connection status; tare,
  timer, flow and ratio are pure TypeScript, so a disconnect never loses the brew.
- **Types cross the boundary through ts-rs**: Rust structs generate `src/lib/types/*.ts`.
