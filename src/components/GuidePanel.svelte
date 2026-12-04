<script lang="ts">
  import type { Brew } from "../lib/brew.svelte";
  import { formatPercent } from "../lib/format";
  import { slotLabel, type Slot } from "../lib/slots";

  let { brew }: { brew: Brew } = $props();

  const SLOTS: Slot[] = [1, 2, 3];
  const view = $derived(brew.view);
  const step = $derived(brew.guide?.step);
  const bar = $derived(Math.min(1, view?.progress ?? 0));
  const running = $derived(brew.runningContent);
  const factory = $derived(running.kind === "factory" ? running.name : null);
  const known = $derived(factory ? brew.recipes[factory].steps.length > 0 : running.kind === "user");
  const learned = $derived(known && factory !== null && factory !== "balanced");
</script>

<section class="card guide" data-step={step}>
  <div class="head">
    <span class="label">Light guide</span>
    <span class="label">{view?.stage}</span>
  </div>
  <p class="title">{view?.title ?? "Follow the light"}</p>
  <p class="pace">{view?.pace ?? " "}</p>

  <div class="progress">
    <div class="track"><div class="fill" style:width="{bar * 100}%"></div></div>
    <span class="pct">
      {#if view?.total}{formatPercent(view.progress)} of {view.total} g{:else}–{/if}
    </span>
  </div>

  <div class="recipes" role="radiogroup" aria-label="Recipe chosen on the scale">
    {#each SLOTS as n}
      <button
        role="radio"
        aria-checked={brew.runningSlot === n}
        class:selected={brew.runningSlot === n}
        onclick={() => brew.pickSlot(n)}>{n} {slotLabel(brew.slots[n - 1])}</button
      >
    {/each}
  </div>
  <p class="hint">
    {#if brew.runningUnknown}
      The scale runs a recipe the app does not know. Pick the slot chosen on the scale.
    {:else if learned && factory}
      Targets learned from your brew.
      <button class="ghost forget" onclick={() => brew.forgetRecipe(factory)}>Forget</button>
    {:else if known}
      Pick the same recipe as on the scale.
    {:else if factory}
      Targets for this recipe are learned during your first complete brew with it.
    {:else}
      Pick the slot chosen on the scale.
    {/if}
  </p>
</section>

<style>
  .head {
    display: flex;
    justify-content: space-between;
  }
  .label {
    font-size: 0.75rem;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--muted);
  }
  .title {
    margin: 10px 0 2px;
    font-size: 1.7rem;
    font-weight: 600;
    line-height: 1.2;
  }
  [data-step="pour"] .title {
    color: var(--ok);
  }
  [data-step="wait"] .title {
    color: var(--danger);
  }
  .pace {
    margin: 0;
    min-height: 1.4em;
    color: var(--warn);
    font-weight: 500;
  }
  .progress {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-top: 12px;
  }
  .track {
    flex: 1;
    height: 10px;
    border-radius: 5px;
    background: var(--line);
    overflow: hidden;
  }
  .fill {
    height: 100%;
    background: var(--accent);
    border-radius: 5px;
    transition: width 0.2s linear;
  }
  .pct {
    flex: none;
    font-variant-numeric: tabular-nums;
    color: var(--muted);
    font-size: 0.9rem;
  }
  .recipes {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 6px;
    margin-top: 16px;
  }
  .recipes button {
    padding: 8px 4px;
    font-size: 0.9rem;
  }
  .recipes button.selected {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--accent-fg);
    font-weight: 600;
  }
  .forget {
    padding: 2px 6px;
    font-size: 0.85rem;
    text-decoration: underline;
  }
  .hint {
    margin: 8px 0 0;
    color: var(--muted);
    font-size: 0.85rem;
  }
</style>
