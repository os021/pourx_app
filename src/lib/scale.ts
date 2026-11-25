/** Connects a Brew to the Rust side: the scale's events and the last status. */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Brew } from "./brew.svelte";
import type { ReadingEvent } from "./types/ReadingEvent";
import type { Status } from "./types/Status";

export async function connectScale(brew: Brew): Promise<() => void> {
  const offReading = await listen<ReadingEvent>("scale://reading", (e) => brew.onReading(e.payload));
  const offStatus = await listen<Status>("scale://status", (e) => brew.onStatus(e.payload));
  brew.onStatus(await invoke<Status>("get_status"));
  return () => {
    offReading();
    offStatus();
  };
}
