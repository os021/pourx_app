import { beforeEach, expect, test, vi } from "vitest";
import type { Brew } from "../src/lib/brew.svelte";

const listeners = new Map<string, (e: { payload: unknown }) => void>();
const invoke = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, f: (e: { payload: unknown }) => void) => {
    listeners.set(name, f);
    return () => listeners.delete(name);
  },
}));

const { connectScale, tauriScaleApi } = await import("../src/lib/scale");

beforeEach(() => {
  listeners.clear();
  invoke.mockReset();
});

test("rcp_10_connect_rereads_slots_on_every_connect", async () => {
  invoke.mockResolvedValue({ state: "connected" });
  const brew = { onStatus: vi.fn(), onReading: vi.fn(), refreshSlots: vi.fn(async () => {}) };
  await connectScale(brew as unknown as Brew);
  expect(brew.refreshSlots).toHaveBeenCalledTimes(1);
  listeners.get("scale://status")!({ payload: { state: "disconnected" } });
  expect(brew.refreshSlots).toHaveBeenCalledTimes(1);
  listeners.get("scale://status")!({ payload: { state: "connected" } });
  expect(brew.refreshSlots).toHaveBeenCalledTimes(2);
  expect(brew.onStatus).toHaveBeenCalledTimes(3);
});

test("rcp_4_tauri_scale_api_invokes_commands", async () => {
  invoke.mockResolvedValue(undefined);
  await tauriScaleApi.upload(2, "ab", []);
  expect(invoke).toHaveBeenCalledWith("upload_recipe", { slot: 2, id: "ab", stages: [] });
  invoke.mockResolvedValue([null, "01", null]);
  expect(await tauriScaleApi.readSlots()).toEqual([null, "01", null]);
  expect(invoke).toHaveBeenLastCalledWith("read_slots");
});
