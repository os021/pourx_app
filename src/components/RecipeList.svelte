<script lang="ts">
  import type { Brew } from "../lib/brew.svelte";
  import { formatRatio } from "../lib/format";
  import { slotLabel, type Slot } from "../lib/slots";
  import { FACTORY_TEMPLATES, newId, ratioOf, template, validate, type UserRecipe } from "../lib/userRecipes";
  import RecipeEditor from "./RecipeEditor.svelte";

  let { brew }: { brew: Brew } = $props();

  const SLOTS: Slot[] = [1, 2, 3];
  const FACTORY = [
    ["Strong", "strong"],
    ["Balanced", "balanced"],
    ["Sour", "sour"],
  ] as const;

  let editing = $state<UserRecipe | null>(null);
  let creating = $state(false);
  let dose = $state("15");
  let water = $state("250");
  let confirmId = $state<string | null>(null);
  let brewedSlot = $state<Slot | null>(null);

  const num = (v: string) => Number(v.replace(",", "."));
  const onScale = (id: string) => SLOTS.filter((n) => brew.slotIds[n - 1] === id);

  function create() {
    editing = template(num(dose), num(water), newId());
    creating = false;
  }
  function fromFactory(name: string, key: (typeof FACTORY)[number][1]) {
    editing = { id: newId(), name, doseG: 20, waterG: 300, steps: structuredClone(FACTORY_TEMPLATES[key]) };
  }
  async function brewIt(id: string) {
    const before = brew.brewPressedAtMs;
    await brew.brewRecipe(id);
    brewedSlot = brew.brewPressedAtMs !== before ? brew.settings!.phoneSlot : null;
  }
</script>

{#if editing}
  {#key editing.id}
    <RecipeEditor {brew} recipe={editing} onclose={() => (editing = null)} />
  {/key}
{:else}
  <section class="card">
    <span class="label">On the scale</span>
    <ul class="on">
      {#each SLOTS as n}
        <li><span>Slot {n}</span><span class="what">{slotLabel(brew.slots[n - 1])}</span></li>
      {/each}
    </ul>
    <div class="phone">
      <span class="label">Phone slot</span>
      <div class="seg" role="radiogroup" aria-label="Phone slot">
        {#each SLOTS as n}
          <button
            role="radio"
            aria-checked={brew.settings?.phoneSlot === n}
            class:selected={brew.settings?.phoneSlot === n}
            onclick={() => brew.setPhoneSlot(n)}>{n}</button
          >
        {/each}
      </div>
    </div>
  </section>

  {#if brewedSlot !== null}
    <p class="note ok">On the scale: press circle, select recipe {brewedSlot}, press circle to start.</p>
  {/if}
  {#if brew.upload.state === "failed"}
    <p class="note bad">Sending to slot {brew.upload.slot} failed: {brew.upload.message}</p>
  {/if}

  {#each brew.userRecipes as r (r.id)}
    <section class="card recipe">
      <div class="head">
        <strong class="name">{r.name}</strong>
        <span class="muted">{r.doseG} g → {r.waterG} g · {formatRatio(ratioOf(r))}</span>
      </div>
      {#if onScale(r.id).length > 0}
        <span class="badge">on scale: {onScale(r.id).join(", ")}</span>
      {/if}
      {#if brew.slotIds[brew.settings!.phoneSlot - 1] !== r.id}
        <span class="muted">Replaces recipe {brew.settings!.phoneSlot}: {slotLabel(brew.slots[brew.settings!.phoneSlot - 1])}</span>
      {/if}
      <div class="row">
        <button class="primary" disabled={!brew.canUpload || validate(r).length > 0} onclick={() => brewIt(r.id)}>Brew</button>
        <button onclick={() => (editing = r)}>Edit</button>
        {#if confirmId === r.id}
          <button class="danger" onclick={() => { brew.deleteRecipe(r.id); confirmId = null; }}>Really delete?</button>
          <button onclick={() => (confirmId = null)}>Keep</button>
        {:else}
          <button onclick={() => (confirmId = r.id)}>Delete</button>
        {/if}
      </div>
    </section>
  {/each}

  {#if creating}
    <section class="card new">
      <div class="two">
        <label><span class="label">Coffee (g)</span><input inputmode="decimal" bind:value={dose} /></label>
        <label><span class="label">Water (g)</span><input inputmode="decimal" bind:value={water} /></label>
      </div>
      <div class="row">
        <button class="primary" disabled={!(num(dose) > 0 && num(water) > 0)} onclick={create}>Create</button>
        <button onclick={() => (creating = false)}>Cancel</button>
      </div>
    </section>
  {:else}
    <div class="row">
      <button class="primary" onclick={() => (creating = true)}>New recipe</button>
    </div>
  {/if}

  <section class="card">
    <span class="label">From factory recipe</span>
    <div class="row">
      {#each FACTORY as [name, key]}
        <button onclick={() => fromFactory(name, key)}>{name}</button>
      {/each}
    </div>
  </section>
{/if}

<style>
  .label {
    font-size: 0.75rem;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--muted);
  }
  .on {
    list-style: none;
    margin: 6px 0 0;
    padding: 0;
  }
  .on li {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    padding: 2px 0;
  }
  .what,
  .name {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .phone {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    margin-top: 12px;
  }
  .seg {
    display: flex;
    gap: 6px;
  }
  .seg button {
    padding: 4px 14px;
  }
  .selected {
    background: var(--accent);
    border-color: var(--accent);
    color: var(--accent-fg);
    font-weight: 600;
  }
  .recipe {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .head {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    gap: 4px 8px;
  }
  .muted {
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .badge {
    align-self: flex-start;
    font-size: 0.8rem;
    padding: 2px 8px;
    border-radius: 10px;
    border: 1px solid var(--ok);
    color: var(--ok);
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 4px;
  }
  .row button {
    flex: 1 1 auto;
  }
  .danger {
    border-color: var(--danger);
    color: var(--danger);
  }
  .new {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .two {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
  }
  label {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }
  input {
    width: 100%;
    min-width: 0;
    font: inherit;
    color: var(--fg);
    background: none;
    border: none;
    border-bottom: 1px solid var(--line);
    padding: 4px 0;
  }
  .note {
    margin: 0;
    font-size: 0.9rem;
  }
  .ok {
    color: var(--ok);
  }
  .bad {
    color: var(--danger);
  }
</style>
