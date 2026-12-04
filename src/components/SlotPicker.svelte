<script lang="ts">
  import type { Brew } from "../lib/brew.svelte";
  import { slotLabel, type Slot } from "../lib/slots";

  let { brew, recipeId, valid }: { brew: Brew; recipeId: string; valid: boolean } = $props();

  const SLOTS: Slot[] = [1, 2, 3];
  const up = $derived(brew.upload);
</script>

<div class="picker">
  <span class="label">Send to the scale</span>
  <div class="slots">
    {#each SLOTS as n}
      <button disabled={!brew.canUpload || !valid} onclick={() => brew.sendToSlot(recipeId, n)}>
        <strong>Slot {n}</strong>
        <small>{slotLabel(brew.slots[n - 1])}</small>
      </button>
    {/each}
  </div>
  {#if !brew.connected}
    <p class="note">Connect the scale to send.</p>
  {:else if !brew.canUpload && up.state !== "sending"}
    <p class="note">Finish the brew on the scale first.</p>
  {/if}
  {#if up.state === "sending"}
    <p class="note">Sending to slot {up.slot}…</p>
  {:else if up.state === "ok"}
    <p class="note ok">Sent to slot {up.slot}.</p>
  {:else if up.state === "failed"}
    <p class="note bad">Sending to slot {up.slot} failed: {up.message}</p>
  {/if}
</div>

<style>
  .label {
    font-size: 0.75rem;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--muted);
  }
  .slots {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 6px;
    margin-top: 6px;
  }
  button {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 8px 4px;
    min-width: 0;
  }
  small {
    color: var(--muted);
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .note {
    margin: 8px 0 0;
    font-size: 0.85rem;
    color: var(--muted);
  }
  .ok {
    color: var(--ok);
  }
  .bad {
    color: var(--danger);
  }
</style>
