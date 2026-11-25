import type { Status } from "./types/Status";

/** What the status bar says (BRW-7: once the scale has been seen, losing it is "Reconnecting…"). */
export function statusLabel(s: Status, seenScale: boolean): string {
  switch (s.state) {
    case "connected":
      return "Connected";
    case "error":
      return s.message;
    case "disconnected":
      return "Reconnecting…";
    case "connecting":
      return seenScale ? "Reconnecting…" : "Connecting…";
    case "scanning":
      return seenScale ? "Reconnecting…" : "Searching for scale…";
  }
}
