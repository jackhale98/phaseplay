<!--
  "Upload a drill": pictures (a whiteboard, a scanned card, a screenshot) plus the details a coach
  needs to find it again; the rest is on the drill's edit page. Like "Upload a play": needs a
  connection, and the drill is created coaches-only and shared once its pictures are in.
-->
<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { goto } from '$app/navigation';
  import {
    CONTACT_LABELS,
    CONTACT_LEVELS,
    DRILL_CATEGORIES,
    DRILL_CATEGORY_LABELS,
    MEDIA_PER_DRILL,
    uuidv7,
    type ContactLevel,
    type DrillCategory,
    type Visibility,
  } from '@phaseplay/shared';
  import { ApiError } from '#lib/api';
  import { app } from '#lib/data/app.svelte';
  import { toasts } from '#lib/stores/toast.svelte';
  import Sheet from '#lib/components/Sheet.svelte';
  import Field from '#lib/components/Field.svelte';
  import Button from '#lib/components/Button.svelte';
  import { IconOffline } from '#lib/icons';
  import { createDrill, patchDrill } from '#lib/features/plays/actions.svelte';
  import PagesEditor from './PagesEditor.svelte';
  import { Drafts } from './drafts.svelte';
  import { applyList, discardEmpty } from './upload';

  let { open = $bindable(false) }: { open: boolean } = $props();

  let drafts = $state(new Drafts(MEDIA_PER_DRILL));
  let title = $state('');
  let category = $state<DrillCategory>('handling');
  let contact = $state<ContactLevel>('none');
  let minutes = $state<number | null>(10);
  let visibility = $state<Visibility>('coaches');
  let description = $state('');
  let error = $state<string | null>(null);
  let titleError = $state<string | null>(null);
  let saving = $state(false);
  /**
   * The drill this sheet is making. It keeps its id until everything is in, so saving again carries
   * on where a failed attempt stopped; `created` once the server has said it has it.
   */
  let createdId: string | null = null;
  let created = false;

  $effect(() => {
    if (!open) return;
    untrack(() => {
      drafts.dispose();
      drafts = new Drafts(MEDIA_PER_DRILL);
      drafts.snapshot();
      title = '';
      category = 'handling';
      contact = 'none';
      minutes = 10;
      visibility = 'coaches';
      description = '';
      error = null;
      titleError = null;
      createdId = null;
      created = false;
    });
    return () => untrack(closed);
  });
  onDestroy(() => drafts.dispose());

  async function save(e: SubmitEvent) {
    e.preventDefault();
    if (saving) return;
    error = null;
    const name = title.trim();
    titleError = name ? null : 'Give the drill a name';
    if (!name) return;
    if (!drafts.count) return void (error = 'Add at least one picture.');
    if (drafts.busy) return void (error = 'Hang on, pictures are still being prepared.');
    if (!navigator.onLine)
      return void (error = "You're offline. Uploading pictures needs a connection.");
    if (app.demo) return void (error = "This is the demo team, so uploads aren't saved.");
    saving = true;
    const fields = {
      title: name.slice(0, 80),
      category,
      contactLevel: contact,
      defaultDurationMin: Math.min(120, Math.max(1, Math.round(minutes ?? 10))),
      description: description.trim(),
    };
    try {
      const again = !!createdId;
      const id = (createdId ??= uuidv7());
      if (!created)
        await createDrill(
          {
            ...fields,
            intensity: 2,
            playersMin: 4,
            playersMax: 16,
            area: { w: 20, h: 20 },
            equipment: {},
            coachingPoints: [],
            setup: '',
            variations: [],
            diagram: null,
            visibility: 'coaches',
            parentId: null,
          },
          id,
          true,
        );
      created = true;
      if (!open) return;
      const list = await drafts.save('drill', id);
      if (list) await applyList('drill', id, list);
      // The details may have changed since an attempt that got as far as creating it. And sharing.
      const patch = { ...(again ? fields : {}), ...(visibility === 'team' ? { visibility } : {}) };
      if (Object.keys(patch).length) await patchDrill(id, patch, 'Drill');
      toasts.success('Drill saved');
      createdId = null;
      if (!open) return;
      open = false;
      await goto(`/drills/${id}`);
    } catch (err) {
      if ((err as Error).name === 'AbortError') error = 'Upload cancelled.';
      else if (err instanceof ApiError) error = err.message;
      else error = (err as Error).message || 'Something went wrong. Try again.';
      if (createdId && drafts.latest) await applyList('drill', createdId, drafts.latest);
    } finally {
      saving = false;
      if (!open) await dropEmpty();
    }
  }

  /** Closed with nothing uploaded: don't leave an empty drill behind. */
  function closed() {
    drafts.cancelAll();
    if (!saving) void dropEmpty(); // otherwise once that has stopped
  }
  async function dropEmpty() {
    const id = createdId;
    createdId = null;
    if (id) await discardEmpty('drill', id);
  }
</script>

<Sheet
  bind:open
  title="Upload a drill"
  description="Photos of a whiteboard, a scanned drill card or a screenshot. Up to {MEDIA_PER_DRILL} pictures."
  size="lg"
>
  <form class="stack" onsubmit={save} novalidate>
    {#if app.demo}
      <p class="note" role="status">This is the demo team, so uploads aren't saved.</p>
    {:else if !app.online}
      <p class="note" role="status">
        <IconOffline /> You're offline. You can pick pictures now, but uploading needs a connection.
      </p>
    {/if}
    <PagesEditor {drafts} noun="photo" locked={saving} />
    <Field label="Name" error={titleError}>
      {#snippet children({ id, describedby })}<input
          {id}
          aria-describedby={describedby}
          bind:value={title}
          maxlength="80"
          placeholder="e.g. Ruck lanes (whiteboard)"
          autocomplete="off"
          required
        />{/snippet}
    </Field>
    <div class="two">
      <Field label="Category">
        {#snippet children({ id })}
          <select {id} bind:value={category}>
            {#each DRILL_CATEGORIES as c (c)}<option value={c}>{DRILL_CATEGORY_LABELS[c]}</option
              >{/each}
          </select>
        {/snippet}
      </Field>
      <Field label="Contact">
        {#snippet children({ id })}
          <select {id} bind:value={contact}>
            {#each CONTACT_LEVELS as c (c)}<option value={c}>{CONTACT_LABELS[c]}</option>{/each}
          </select>
        {/snippet}
      </Field>
      <Field label="Minutes">
        {#snippet children({ id })}<input
            {id}
            type="number"
            inputmode="numeric"
            min="1"
            max="120"
            bind:value={minutes}
          />{/snippet}
      </Field>
      <Field label="Who can see it">
        {#snippet children({ id })}
          <select {id} bind:value={visibility}>
            <option value="coaches">Coaches only</option>
            <option value="team">The whole team</option>
          </select>
        {/snippet}
      </Field>
    </div>
    <Field label="How it runs">
      {#snippet children({ id })}<textarea {id} bind:value={description} maxlength="2000" rows="2"
        ></textarea>{/snippet}
    </Field>
    {#if error}<p class="err" role="alert">{error}</p>{/if}
    <div class="actions">
      <Button onclick={() => (saving ? drafts.cancelAll() : (open = false))}
        >{saving ? 'Cancel upload' : 'Cancel'}</Button
      >
      <Button type="submit" variant="primary" loading={saving} disabled={!app.online || drafts.busy}
        >Save drill</Button
      >
    </div>
  </form>
</Sheet>

<style>
  .two {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: var(--s-3);
  }
  .note {
    display: flex;
    gap: var(--s-2);
    align-items: center;
    margin: 0;
    padding: var(--s-3);
    border-radius: var(--r-md);
    background: var(--warn-soft);
    font-size: var(--t-14);
  }
  .note :global(svg) {
    flex: none;
    width: 18px;
    height: 18px;
  }
  .err {
    margin: 0;
    padding: var(--s-3);
    border-radius: var(--r-md);
    background: var(--danger-soft);
    font-size: var(--t-14);
  }
  .actions {
    display: flex;
    justify-content: flex-end;
    gap: var(--s-2);
  }
</style>
