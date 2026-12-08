/**
 * Temporary diagnostics for the iPhone light-guide timer (2026-12-08). Writes to the web
 * console (Safari Web Inspector on iOS) in dev builds only; silent in release builds and tests.
 */
const enabled = import.meta.env.DEV && import.meta.env.MODE !== "test";

export function debug(...args: unknown[]): void {
  if (enabled) console.debug("[pourx]", ...args);
}
