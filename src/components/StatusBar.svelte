<script lang="ts">
  import type { Brew } from "../lib/brew.svelte";
  import { statusLabel } from "../lib/status";

  let { brew }: { brew: Brew } = $props();
  const label = $derived(statusLabel(brew.status, brew.rawG !== null));
</script>

<header>
  <span class="status" class:ok={brew.connected} class:err={brew.status.state === "error"}>
    <span class="dot"></span>{label}
  </span>
  <span class="tare">
    {#if brew.guide}
      <span class="mode">Light guide</span>
    {:else}
    {#if brew.offset !== 0}
      <button class="ghost" onclick={() => brew.clearTare()}>Clear</button>
    {/if}
    <button onclick={() => brew.tare()} disabled={brew.rawG === null}>Tare</button>
    {/if}
  </span>
</header>

<style>
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .status {
    display: flex;
    align-items: center;
    gap: 8px;
    color: var(--muted);
    font-size: 0.95rem;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dot {
    flex: none;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--warn);
    animation: pulse 1.4s ease-in-out infinite;
  }
  .ok .dot {
    background: var(--ok);
    animation: none;
  }
  .err .dot {
    background: var(--danger);
    animation: none;
  }
  .err {
    color: var(--danger);
  }
  .mode {
    font-size: 0.85rem;
    color: var(--muted);
    padding: 8px 0;
  }
  .tare {
    display: flex;
    gap: 8px;
    flex: none;
  }
  @keyframes pulse {
    50% {
      opacity: 0.3;
    }
  }
</style>
