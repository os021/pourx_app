<script lang="ts">
  import type { Brew } from "../lib/brew.svelte";
  import { formatPercent, formatWeight } from "../lib/format";

  let { brew }: { brew: Brew } = $props();

  const parse = (v: string): number | null => {
    const n = Number(v.replace(",", "."));
    return v.trim() === "" || !Number.isFinite(n) || n <= 0 ? null : n;
  };
  const bar = $derived(Math.min(1, brew.progress ?? 0));
</script>

<section class="card">
  <div class="fields">
    <label>
      <span class="label">Coffee</span>
      <span class="input">
        <input
          inputmode="decimal"
          value={brew.settings?.dose ?? ""}
          onchange={(e) => brew.setDose(parse(e.currentTarget.value))}
          aria-label="Coffee dose in grams"
        /><span class="suffix">g</span>
      </span>
    </label>
    <label>
      <span class="label">Ratio</span>
      <span class="input">
        <span class="prefix">1:</span><input
          inputmode="decimal"
          value={brew.settings?.ratio ?? ""}
          onchange={(e) => brew.setRatio(parse(e.currentTarget.value))}
          aria-label="Brew ratio, grams of water per gram of coffee"
        />
      </span>
    </label>
    <div>
      <span class="label">Target</span>
      <span class="target">{formatWeight(brew.target)} <small>g</small></span>
    </div>
  </div>

  <div class="progress" class:over={(brew.progress ?? 0) > 1.0}>
    <div class="track"><div class="fill" style:width="{bar * 100}%"></div></div>
    <span class="pct">{formatPercent(brew.progress)}</span>
  </div>
</section>

<style>
  .fields {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 12px;
  }
  label,
  .fields > div {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }
  .label {
    font-size: 0.75rem;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--muted);
  }
  .input {
    display: flex;
    align-items: baseline;
    gap: 4px;
    border-bottom: 1px solid var(--line);
  }
  input {
    width: 100%;
    min-width: 0;
    font: inherit;
    font-size: 1.3rem;
    font-variant-numeric: tabular-nums;
    color: var(--fg);
    background: none;
    border: none;
    padding: 4px 0;
  }
  input:focus {
    outline: none;
  }
  .input:focus-within {
    border-color: var(--accent);
  }
  .prefix,
  .suffix,
  small {
    color: var(--muted);
  }
  .target {
    font-size: 1.3rem;
    padding: 4px 0;
    font-variant-numeric: tabular-nums;
  }
  .progress {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-top: 16px;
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
  .over .fill {
    background: var(--warn);
  }
  .pct {
    width: 4.5em;
    text-align: right;
    font-variant-numeric: tabular-nums;
    color: var(--muted);
  }
</style>
