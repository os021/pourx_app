# Building PourX for iPhone (on the Mac)

Apple only allows iOS builds on a Mac with Xcode. Everything the iPhone needs is already in
this repo: the Bluetooth permission text (`src-tauri/Info.ios.plist`) and the CoreBluetooth
framework (`bundle.iOS.frameworks` in `src-tauri/tauri.conf.json`). The Xcode project itself
(`src-tauri/gen/apple/`) is generated on the Mac in step 4.

> Written on Linux, where Tauri's `ios` commands do not exist, so these steps have not been run
> yet. If a flag differs, `bun run tauri ios <command> --help` on the Mac shows the current one.

## 1. One-time Mac setup

1. Install **Xcode** from the App Store, open it once and accept the license. Then in
   Terminal: `xcode-select --install`.
2. Install **Rust** with rustup (<https://rustup.rs>), then add the iPhone targets:
   ```sh
   rustup target add aarch64-apple-ios aarch64-apple-ios-sim
   ```
3. Install **Bun**: `curl -fsSL https://bun.sh/install | bash` (or `brew install oven-sh/bun/bun`).
4. In Xcode → Settings → Accounts, add your **Apple ID**. Note the Team ID shown for it.

## 2. One-time iPhone setup

1. Plug the iPhone into the Mac with a cable and tap **Trust** on the phone.
2. Turn on **Developer Mode**: Settings → Privacy & Security → Developer Mode → on, restart,
   confirm.

## 3. Get the code onto the Mac

Clone or copy `~/Code/rust/pourx` from the Linux machine. Leave out `node_modules/` and
`src-tauri/target/`; they are rebuilt on the Mac.

## 4. Generate the Xcode project (first time only)

```sh
cd pourx
bun install
bun run tauri ios init
```

Set your team once, in `src-tauri/tauri.conf.json` under `bundle.iOS`:
`"developmentTeam": "<your Team ID>"` (or set it in Xcode under Signing & Capabilities).

## 5. Install on the iPhone

**To use it day to day** (the app works on its own, no Mac needed while brewing):

```sh
bun run tauri ios build --open
```

In Xcode: pick your iPhone as the run destination at the top, then Product → Scheme → Edit
Scheme → Run → Build Configuration → **Release**, and press **Run** (▶). The app is installed
and starts.

**While changing the code** (live reload; the phone loads the screen from the Mac over Wi-Fi,
so the Mac must stay on the same network):

```sh
bun run tauri ios dev
```

and choose the iPhone when asked.

## 6. First launch

- iOS asks **"PourX would like to use Bluetooth"** → Allow. If you tap Don't Allow, the app
  shows "Bluetooth permission denied"; turn it on later in Settings → PourX → Bluetooth.
- Wake the scale (square button). The status should go Searching → Connecting → Connected.

## How long the install lasts

- **Free Apple ID**: the app stops opening after **7 days**. Re-run step 5 (Release) to
  reinstall; your dose and ratio settings are kept.
- **Paid Apple Developer Program** ($99/year): installs last a year, and TestFlight works.

## Notes

- The iOS **simulator has no Bluetooth**. Use it only to check the layout.
- `POURX_FAKE_SCALE=1` (the replay) is for the desktop; it cannot be set on the phone.
- On iOS the scale's address is a per-phone UUID, which is why the app finds the scale by its
  name `POURX`.
