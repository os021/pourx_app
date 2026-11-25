<script lang="ts">
  import type { Brew } from "../lib/brew.svelte";
  import { segments } from "../lib/graph";

  let { brew }: { brew: Brew } = $props();

  const W = 300;
  const H = 110;
  const MIN_SPAN_MS = 60_000; // the x axis covers at least a minute
  const MIN_PEAK = 8; // g/s

  const span = $derived(Math.max(MIN_SPAN_MS, brew.graph.at(-1)?.elapsedMs ?? 0));
  const peak = $derived(Math.max(MIN_PEAK, ...brew.graph.map((p) => p.flow)));
  const lines = $derived(
    segments(brew.graph).map((seg) =>
      seg
        .map((p) => {
          const x = (p.elapsedMs / span) * W;
          const y = H - (Math.max(0, p.flow) / peak) * H;
          return `${x.toFixed(1)},${y.toFixed(1)}`;
        })
        .join(" "),
    ),
  );
</script>

<section class="card">
  <div class="head">
    <span class="label">Flow</span>
    <span class="label">peak {peak.toFixed(0)} g/s</span>
  </div>
  <svg viewBox="0 0 {W} {H}" preserveAspectRatio="none" role="img" aria-label="Flow rate over the brew">
    <line x1="0" y1={H / 2} x2={W} y2={H / 2} class="grid" />
    {#each lines as points}
      <polyline {points} />
    {/each}
  </svg>
  {#if brew.graph.length < 2}
    <p class="hint">Starts when you pour</p>
  {/if}
</section>

<style>
  .card {
    position: relative;
  }
  .head {
    display: flex;
    justify-content: space-between;
    margin-bottom: 6px;
  }
  .label {
    font-size: 0.75rem;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--muted);
  }
  svg {
    display: block;
    width: 100%;
    height: 110px;
    overflow: visible;
  }
  polyline {
    fill: none;
    stroke: var(--accent);
    stroke-width: 2.5;
    stroke-linejoin: round;
    stroke-linecap: round;
    vector-effect: non-scaling-stroke;
  }
  .grid {
    stroke: var(--line);
    stroke-dasharray: 3 4;
    vector-effect: non-scaling-stroke;
  }
  .hint {
    position: absolute;
    inset: 30px 0 0;
    display: grid;
    place-items: center;
    margin: 0;
    color: var(--muted);
    font-size: 0.9rem;
  }
</style>
