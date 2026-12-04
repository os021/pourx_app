/** Connects a Brew to the Rust side: the scale's events, the last status, and the recipe commands. */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Brew, ScaleApi } from "./brew.svelte";
import type { ReadingEvent } from "./types/ReadingEvent";
import type { Stage } from "./types/Stage";
import type { Status } from "./types/Status";

/** The Tauri commands `upload_recipe` and `read_slots` (RCP-4, RCP-10). Rejections are message strings. */
export const tauriScaleApi: ScaleApi = {
  upload: (slot: number, id: string, stages: Stage[]) => invoke<void>("upload_recipe", { slot, id, stages }),
  readSlots: () => invoke<(string | null)[]>("read_slots"),
};

export async function connectScale(brew: Brew): Promise<() => void> {
  const onStatus = (s: Status) => {
    brew.onStatus(s);
    // RCP-10: the slots are read on every connect.
    if (s.state === "connected") void brew.refreshSlots();
  };
  const offReading = await listen<ReadingEvent>("scale://reading", (e) => brew.onReading(e.payload));
  const offStatus = await listen<Status>("scale://status", (e) => onStatus(e.payload));
  onStatus(await invoke<Status>("get_status"));
  return () => {
    offReading();
    offStatus();
  };
}
