<script lang="ts">
  import { onMount } from "svelte";
  import FlowGraph from "./components/FlowGraph.svelte";
  import GuidePanel from "./components/GuidePanel.svelte";
  import RecipeList from "./components/RecipeList.svelte";
  import RatioPanel from "./components/RatioPanel.svelte";
  import StatusBar from "./components/StatusBar.svelte";
  import WeightDisplay from "./components/WeightDisplay.svelte";
  import { createBrew } from "./lib/brew.svelte";
  import { connectScale, tauriScaleApi } from "./lib/scale";

  const storage = (() => {
    try {
      return window.localStorage;
    } catch {
      return null;
    }
  })();
  let view = $state<"brew" | "recipes">("brew");
  const brew = createBrew(storage, undefined, tauriScaleApi);

  onMount(() => {
    let off: (() => void) | undefined;
    connectScale(brew).then((f) => (off = f));
    const tick = setInterval(() => brew.tick(), 250);
    return () => {
      clearInterval(tick);
      off?.();
    };
  });
</script>

<main>
  <StatusBar {brew} />
  <div class="tabs" role="tablist">
    <button role="tab" aria-selected={view === "brew"} class:selected={view === "brew"} onclick={() => (view = "brew")}>Brew</button>
    <button role="tab" aria-selected={view === "recipes"} class:selected={view === "recipes"} onclick={() => (view = "recipes")}>Recipes</button>
  </div>
  {#if view === "recipes"}
    <RecipeList {brew} />
  {:else}
  <WeightDisplay {brew} />
  {#if brew.guide}
    <GuidePanel {brew} />
  {:else}
    <RatioPanel {brew} />
  {/if}
  <FlowGraph {brew} />
  <div class="controls">
    <button class="primary" onclick={() => brew.startStop()}>
      {brew.timer.running ? "Stop" : brew.elapsedMs > 0 ? "Resume" : "Start"}
    </button>
    <button onclick={() => brew.reset()} disabled={brew.timer.running}>Reset</button>
  </div>
  <label class="auto">
    <input
      type="checkbox"
      checked={brew.settings?.autoStart}
      onchange={(e) => brew.setAutoStart(e.currentTarget.checked)}
    />
    Start the timer when I start pouring
  </label>
  {/if}
</main>

<style>
  main {
    display: flex;
    flex-direction: column;
    gap: 14px;
    max-width: 480px;
    margin: 0 auto;
    padding: calc(12px + env(safe-area-inset-top)) calc(16px + env(safe-area-inset-right))
      calc(20px + env(safe-area-inset-bottom)) calc(16px + env(safe-area-inset-left));
  }
  .tabs {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 6px;
  }
  .tabs .selected {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--accent-fg);
    font-weight: 600;
  }
  .controls {
    display: grid;
    grid-template-columns: 2fr 1fr;
    gap: 10px;
  }
  .controls button {
    padding: 16px;
    font-size: 1.1rem;
  }
  .auto {
    display: flex;
    align-items: center;
    gap: 10px;
    color: var(--muted);
    font-size: 0.95rem;
  }
  .auto input {
    width: 20px;
    height: 20px;
    accent-color: var(--accent);
  }
</style>
