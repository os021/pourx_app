<script lang="ts">
  import type { Brew } from "../lib/brew.svelte";
  import { formatRatio, formatTime } from "../lib/format";
  import { addStep, canSave, canSend, notFinite, moveStep, removeStep, sameRecipe, savedAfter, setKind } from "../lib/recipeEdit";
  import { ratioOf, totalSeconds, validate, type UserRecipe } from "../lib/userRecipes";
  import SlotPicker from "./SlotPicker.svelte";

  let { brew, recipe, onclose }: { brew: Brew; recipe: UserRecipe; onclose: () => void } = $props();

  // Editing works on a copy; Cancel just drops it.
  // svelte-ignore state_referenced_locally
  let draft = $state<UserRecipe>(structuredClone($state.snapshot(recipe)));
  const problems = $derived(validate(draft));
  const unsaveable = $derived(notFinite(draft));
  const unchanged = $derived(sameRecipe(brew.userRecipes.find((r) => r.id === draft.id), $state.snapshot(draft)));

  function save() {
    const before = brew.userRecipes;
    brew.saveRecipe($state.snapshot(draft));
    const saved = savedAfter(before, brew.userRecipes, draft.id);
    if (saved) draft = structuredClone($state.snapshot(saved));
  }

  const num = (v: string): number => (v.trim() === "" ? NaN : Number(v.replace(",", ".")));
</script>

<section class="card editor">
  <label class="field">
    <span class="label">Name</span>
    <input class="text" bind:value={draft.name} aria-label="Recipe name" />
  </label>
  <div class="two">
    <label class="field">
      <span class="label">Coffee (g)</span>
      <input class="text" inputmode="decimal" value={draft.doseG} onchange={(e) => (draft.doseG = num(e.currentTarget.value))} />
    </label>
    <label class="field">
      <span class="label">Water (g)</span>
      <input class="text" inputmode="decimal" value={draft.waterG} onchange={(e) => (draft.waterG = num(e.currentTarget.value))} />
    </label>
  </div>
  <p class="sum">{formatRatio(ratioOf(draft))} · {formatTime(totalSeconds(draft) * 1000)}</p>

  <ol class="steps">
    {#each draft.steps as step, i}
      <li>
        <span class="n">{i + 1}</span>
        <select
          value={step.kind}
          aria-label="Step {i + 1} kind"
          onchange={(e) => (draft.steps = setKind(draft.steps, i, e.currentTarget.value as "pour" | "wait" | "stir"))}
        >
          <option value="pour">Pour</option>
          <option value="wait">Wait</option>
          <option value="stir">Stir</option>
        </select>
        {#if step.kind === "pour"}
          <label class="num">
            <input class="text" inputmode="decimal" aria-label="Step {i + 1} target in grams" value={step.targetG} onchange={(e) => (step.targetG = num(e.currentTarget.value))} />g
          </label>
        {/if}
        <label class="num">
          <input class="text" inputmode="numeric" aria-label="Step {i + 1} seconds" value={step.seconds} onchange={(e) => (step.seconds = num(e.currentTarget.value))} />s
        </label>
        <span class="acts">
          <button class="ghost" aria-label="Move step {i + 1} up" disabled={i === 0} onclick={() => (draft.steps = moveStep(draft.steps, i, -1))}>↑</button>
          <button class="ghost" aria-label="Move step {i + 1} down" disabled={i === draft.steps.length - 1} onclick={() => (draft.steps = moveStep(draft.steps, i, 1))}>↓</button>
          <button class="ghost" aria-label="Remove step {i + 1}" onclick={() => (draft.steps = removeStep(draft.steps, i))}>✕</button>
        </span>
      </li>
    {/each}
  </ol>
  <div class="row">
    <button onclick={() => (draft.steps = addStep(draft.steps, "pour"))}>Add pour</button>
    <button onclick={() => (draft.steps = addStep(draft.steps, "wait"))}>Add pause</button>
  </div>

  {#if unsaveable.length > 0 || problems.length > 0}
    <ul class="problems">
      {#each unsaveable as p}<li>{p} Fix it to save.</li>{/each}
      {#each problems as p}<li>{p}</li>{/each}
    </ul>
  {/if}

  <div class="row">
    <button class="primary" disabled={!canSave(draft)} onclick={save}>Save</button>
    <button onclick={onclose}>{unchanged ? "Done" : "Cancel"}</button>
  </div>

  <SlotPicker {brew} recipeId={draft.id} valid={canSend(problems.length === 0, unchanged, true)} />
  {#if problems.length === 0 && !unchanged}
    <p class="hint">Save to send.</p>
  {/if}
</section>

<style>
  .editor {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .label {
    font-size: 0.75rem;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--muted);
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }
  .two {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
  }
  .text,
  select {
    width: 100%;
    min-width: 0;
    font: inherit;
    color: var(--fg);
    background: none;
    border: none;
    border-bottom: 1px solid var(--line);
    padding: 4px 0;
  }
  .text:focus,
  select:focus {
    outline: none;
    border-color: var(--accent);
  }
  .sum {
    margin: 0;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .steps {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .steps li {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 8px;
  }
  .n {
    color: var(--muted);
    width: 1.2em;
  }
  select {
    width: auto;
    background: var(--card);
  }
  .num {
    display: flex;
    align-items: baseline;
    gap: 2px;
    flex: 1 1 4.5em;
    min-width: 0;
    color: var(--muted);
  }
  .acts {
    display: flex;
    margin-left: auto;
  }
  .acts button {
    padding: 4px 8px;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .row button {
    flex: 1 1 auto;
  }
  .problems {
    margin: 0;
    padding-left: 1.2em;
    color: var(--danger);
    font-size: 0.9rem;
  }
  .hint {
    margin: 0;
    color: var(--muted);
    font-size: 0.85rem;
  }
</style>
