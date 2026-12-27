<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import { type DrillFull, type Play } from '@phaseplay/shared';
  import { migratePlay } from '@phaseplay/diagram/migrate';
  import { newPlay } from '@phaseplay/diagram/presets';
  import { app } from '#lib/data/app.svelte';
  import { within } from '#lib/data/idb';
  import { sameJson } from '#lib/data/same';
  import { toasts } from '#lib/stores/toast.svelte';
  import { activeMembers } from '#lib/data/selectors';
  import EmptyState from '#lib/components/EmptyState.svelte';
  import Button from '#lib/components/Button.svelte';
  import Editor from '#lib/features/plays/editor/Editor.svelte';
  import ConflictBar from '#lib/features/plays/editor/ConflictBar.svelte';
  import DrillForm, { type DrillDetails } from '#lib/features/drills/DrillForm.svelte';
  import { Autosave } from '#lib/features/plays/autosave.svelte';
  import {
    whenTeam,
    docGet,
    openDraft,
    type Draft,
    drillDraftKey,
    loadDrill,
    rememberDrill,
  } from '#lib/features/plays/persist';
  import { createDrill, drillFields, patchDrill } from '#lib/features/plays/actions.svelte';
  import { setArea } from '#lib/features/plays/ops';

  const id = page.params.id ?? '';
  const s = $derived(app.snap);
  let initial = $state.raw<Play | null>(null);
  let server = $state.raw<DrillFull | null>(null);
  let status = $state<'loading' | 'ready' | 'missing'>('loading');
  let current: Play | null = null;
  let editor: ReturnType<typeof Editor> | undefined = $state();
  let conflict = $state.raw<DrillFull | null>(null);
  let settling = $state(false);
  let details = $state(false);

  const row = $derived(s?.rows.drills[id] ?? server);
  const value = $derived<DrillDetails | null>(
    row
      ? {
          title: row.title,
          category: row.category,
          contactLevel: row.contactLevel,
          intensity: row.intensity,
          playersMin: row.playersMin,
          playersMax: row.playersMax,
          area: row.area,
          equipment: row.equipment,
          defaultDurationMin: row.defaultDurationMin,
          description: row.description,
          coachingPoints: row.coachingPoints,
          setup: row.setup,
          variations: row.variations,
          visibility: row.visibility,
        }
      : null,
  );
  const title = $derived(row?.title ?? initial?.title ?? '');
  let diagramNow = $state.raw<Play | null>(null);

  const autosave = new Autosave({
    key: drillDraftKey(id),
    snapshot: () => ({ diagram: current }),
    send: async (baseVersion, draft) => {
      const diagram = current;
      if (!diagram) return;
      await patchDrill(id, { diagram }, 'Drill', baseVersion, draft);
      const from = server;
      if (!from) return;
      // Labelled with the version it was drawn on, so it never passes for someone else's later one.
      const version = await app.ownVersion('drills', id, baseVersion ?? from.version);
      const row = s?.rows.drills[id] ?? {};
      rememberDrill({ ...from, ...row, diagram, hasDiagram: true, version });
    },
  });

  /** Nothing drawn yet: an empty area of the drill's size. */
  function blank(d: DrillFull): Play {
    const p = newPlay({ id, title: d.title, mode: 'drill', format: 'any' });
    p.background = { kind: 'grass', w: d.area.w, h: d.area.h };
    return p;
  }

  onMount(() => {
    if (app.role && !app.can('drills.manage')) {
      void goto(`/drills/${id}`, { replace: true });
      return;
    }
    void (async () => {
      await whenTeam();
      const [draft, loaded] = await Promise.all([
        docGet<Draft & { diagram: Play }>(drillDraftKey(id)),
        loadDrill(id, app.snap?.rows.drills[id]?.version),
      ]);
      server = loaded.value;
      let data: Play | null = null;
      if (draft?.diagram) {
        try {
          data = migratePlay(draft.diagram);
        } catch {
          data = null;
        }
      }
      const mine = data;
      const opened = await openDraft('drills', id, mine ? draft : undefined, server, () =>
        sameJson(mine, server?.diagram),
      );
      if (!opened.draft) data = null;
      data ??= server?.diagram ?? null;
      if (!data && server) data = blank(server);
      if (!data) {
        status = 'missing';
        return;
      }
      current = data;
      diagramNow = data;
      initial = data;
      status = 'ready';
      autosave.open(opened.base);
      if (opened.next === 'save') autosave.touch();
      else if (opened.next === 'choose') choose(server!);
    })();
    const off = app.onConflict((entity, latest) => {
      if (entity !== 'drills' || latest.id !== id) return;
      choose(latest as DrillFull);
      return true;
    });
    const leave = () => void autosave.flush();
    addEventListener('pagehide', leave);
    return () => {
      off();
      removeEventListener('pagehide', leave);
      autosave.dispose();
    };
  });

  function onchange(p: Play) {
    current = p;
    diagramNow = p;
    autosave.touch();
  }
  async function close() {
    await autosave.flush();
    await goto(`/drills/${id}`);
  }
  function saveDetails(v: DrillDetails) {
    editor?.apply((p) => setArea({ ...p, title: v.title }, v.area.w, v.area.h), 'Details');
    void patchDrill(id, v, 'Drill details', detailsBase);
  }

  /** The version the details form was filled from. */
  let detailsBase: number | undefined;
  $effect(() => {
    if (details) detailsBase = untrack(() => row?.version);
  });

  function choose(theirs: DrillFull) {
    autosave.hold();
    conflict = theirs;
  }
  function keepMine() {
    const c = conflict;
    conflict = null;
    if (c) void autosave.keepMine(c.version);
  }
  async function takeTheirs() {
    const c = conflict;
    if (!c) return;
    let theirs: Play;
    try {
      theirs = c.diagram ? migratePlay(c.diagram) : blank(c);
    } catch {
      // Still to be settled, so nothing is sent meanwhile: the other two choices work.
      toasts.error("Their version can't be opened here. Keep yours, or save it as a copy.");
      return;
    }
    settling = true;
    editor?.replace(theirs);
    current = theirs;
    server = c;
    rememberDrill(c);
    // Settled on this device before the question goes: left any sooner, it would ask again.
    await within(autosave.takeTheirs(c.version)).catch(() => {});
    settling = false;
    if (conflict === c) conflict = null;
  }
  async function saveCopy() {
    const c = conflict;
    const base = c ?? server;
    const mine = current;
    conflict = null;
    if (!base || !mine) return;
    const nid = await createDrill({
      ...drillFields(base),
      title: `${base.title} (copy)`.slice(0, 80),
      diagram: structuredClone(mine),
      visibility: 'coaches',
    });
    // Mine lives on as the copy; this drill goes back to theirs.
    if (c) await autosave.takeTheirs(c.version);
    location.assign(`/drills/${nid}/edit`);
  }
</script>

<svelte:head><title>Edit {title || 'drill'} · Phaseplay</title></svelte:head>

{#if status === 'ready' && initial}
  <h1 class="sr-only">Edit {title}</h1>
  <Editor
    bind:this={editor}
    {initial}
    {title}
    status={autosave.label}
    members={activeMembers(s)}
    {onchange}
    ondetails={() => (details = true)}
    onclose={close}
  />
  {#if value}<DrillForm
      bind:open={details}
      {value}
      diagram={diagramNow}
      onsave={saveDetails}
    />{/if}
  {#if conflict}<ConflictBar
      busy={settling}
      onmine={keepMine}
      ontheirs={takeTheirs}
      oncopy={saveCopy}
    />{/if}
{:else if status === 'missing'}
  <div class="page">
    <EmptyState
      title="Can't open this drill"
      body="It may have been deleted, or it isn't saved on this device yet."
    >
      {#snippet action()}<Button href="/playbook?tab=drills">Back to drills</Button>{/snippet}
    </EmptyState>
  </div>
{:else}
  <div class="loading" role="status"><span class="sr-only">Opening the editor</span></div>
{/if}

<style>
  .loading {
    position: fixed;
    inset: 0;
    background: #2f6b3a;
  }
</style>
