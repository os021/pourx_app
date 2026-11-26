<script lang="ts">
  import type { Brew } from "../lib/brew.svelte";
  import { formatFlow, formatTime, formatWeight } from "../lib/format";

  let { brew }: { brew: Brew } = $props();
</script>

<section class="card" class:stale={!brew.connected}>
  <div class="weight">
    <span class="value">{formatWeight(brew.shownG)}</span><span class="unit">g</span>
  </div>
  <div class="row">
    <div>
      <span class="label">{brew.guide ? "Scale timer" : "Time"}</span>
      <span class="num">{formatTime(brew.shownTimerMs)}</span>
    </div>
    <div>
      <span class="label">Flow</span>
      <span class="num">{formatFlow(brew.flow)}<small> g/s</small></span>
    </div>
  </div>
</section>

<style>
  .card {
    text-align: center;
    transition: opacity 0.3s;
  }
  .stale {
    opacity: 0.45;
  }
  .weight {
    font-variant-numeric: tabular-nums;
    line-height: 1;
    padding: 8px 0 16px;
  }
  .value {
    font-size: clamp(3.5rem, 20vw, 5.5rem);
    font-weight: 600;
    letter-spacing: -0.02em;
  }
  .unit {
    font-size: 1.6rem;
    color: var(--muted);
    margin-left: 6px;
  }
  .row {
    display: grid;
    grid-template-columns: 1fr 1fr;
    border-top: 1px solid var(--line);
    padding-top: 12px;
  }
  .row > div {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .label {
    font-size: 0.75rem;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--muted);
  }
  .num {
    font-size: 1.9rem;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
  }
  small {
    font-size: 0.9rem;
    color: var(--muted);
  }
</style>
