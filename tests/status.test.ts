import { expect, test } from "vitest";
import { statusLabel } from "../src/lib/status";

test("brw_7_status_label", () => {
  expect(statusLabel({ state: "scanning" }, false)).toBe("Searching for scale…");
  expect(statusLabel({ state: "connecting" }, false)).toBe("Connecting…");
  expect(statusLabel({ state: "connected" }, false)).toBe("Connected");
  // Once the scale has been seen, losing it reads as reconnecting.
  expect(statusLabel({ state: "disconnected" }, true)).toBe("Reconnecting…");
  expect(statusLabel({ state: "scanning" }, true)).toBe("Reconnecting…");
  expect(statusLabel({ state: "connecting" }, true)).toBe("Reconnecting…");
  expect(statusLabel({ state: "error", message: "Bluetooth permission denied" }, true)).toBe(
    "Bluetooth permission denied",
  );
});
