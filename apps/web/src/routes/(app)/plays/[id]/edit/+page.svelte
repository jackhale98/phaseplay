<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import { uuidv7, type Play, type PlayFull } from '@phaseplay/shared';
  import { migratePlay } from '@phaseplay/diagram/migrate';
  import { app } from '#lib/data/app.svelte';
  import { within } from '#lib/data/idb';
  import { sameJson } from '#lib/data/same';
  import { toasts } from '#lib/stores/toast.svelte';
  import { activeMembers } from '#lib/data/selectors';
  import EmptyState from '#lib/components/EmptyState.svelte';
  import Button from '#lib/components/Button.svelte';
  import Editor from '#lib/features/plays/editor/Editor.svelte';
  import ConflictBar from '#lib/features/plays/editor/ConflictBar.svelte';
  import MetaSheet, { type MetaValues } from '#lib/features/plays/MetaSheet.svelte';
  import { Autosave } from '#lib/features/plays/autosave.svelte';
  import {
    whenTeam,
    docGet,
    openDraft,
    type Draft,
    loadPlay,
    playDraftKey,
    rememberPlay,
  } from '#lib/features/plays/persist';
  import { createPlay, patchPlay } from '#lib/features/plays/actions.svelte';

  const id = page.params.id ?? '';
  const s = $derived(app.snap);
  let initial = $state.raw<Play | null>(null);
  let server = $state.raw<PlayFull | null>(null);
  let status = $state<'loading' | 'ready' | 'missing'>('loading');
  let current: Play | null = null;
  let editor: ReturnType<typeof Editor> | undefined = $state();
  let conflict = $state.raw<PlayFull | null>(null);
  let settling = $state(false);
  let details = $state(false);

  const row = $derived(s?.rows.plays[id]);
  const meta = $derived<MetaValues | null>(
    (row ?? server)
      ? {
          title: (row ?? server)!.title,
          category: (row ?? server)!.category,
          tags: (row ?? server)!.tags,
          format: (row ?? server)!.format,
          visibility: (row ?? server)!.visibility,
          description: (row ?? server)!.description,
        }
      : null,
  );
  const title = $derived(meta?.title ?? initial?.title ?? '');

  const autosave = new Autosave({
    key: playDraftKey(id),
    snapshot: () => ({ data: current }),
    send: async (baseVersion, draft) => {
      const data = current;
      if (!data) return;
      await patchPlay(id, { data, title: data.title }, 'Play', baseVersion, draft);
      const from = server ?? (row as PlayFull | undefined);
      if (!from) return;
      // Labelled with the version it was drawn on, so it never passes for someone else's later one.
      const version = await app.ownVersion('plays', id, baseVersion ?? from.version);
      rememberPlay({ ...from, ...(row ?? {}), data, frameCount: data.frames.length, version });
    },
  });

  onMount(() => {
    // Picture plays have no diagram to draw: their pages are edited from the play itself.
    if ((app.role && !app.can('plays.manage')) || app.snap?.rows.plays[id]?.kind === 'picture') {
      void goto(`/plays/${id}`, { replace: true });
      return;
    }
    void (async () => {
      await whenTeam();
      const [draft, loaded] = await Promise.all([
        docGet<Draft & { data: Play }>(playDraftKey(id)),
        loadPlay(id, app.snap?.rows.plays[id]?.version),
      ]);
      server = loaded.value;
      let data: Play | null = null;
      if (draft?.data) {
        try {
          data = migratePlay(draft.data);
        } catch {
          data = null;
        }
      }
      const mine = data;
      const opened = await openDraft('plays', id, mine ? draft : undefined, server, () =>
        sameJson(mine, server?.data),
      );
      if (!opened.draft) data = null;
      data ??= server?.data ?? null;
      if (!data) {
        status = 'missing';
        return;
      }
      current = data;
      initial = data;
      status = 'ready';
      autosave.open(opened.base);
      if (opened.next === 'save') autosave.touch();
      else if (opened.next === 'choose') choose(server!);
    })();
    const off = app.onConflict((entity, latest) => {
      if (entity !== 'plays' || latest.id !== id) return;
      choose(latest as PlayFull);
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
    autosave.touch();
  }
  async function close() {
    await autosave.flush();
    await goto(`/plays/${id}`);
  }
  function saveMeta(v: MetaValues) {
    editor?.apply((p) => ({ ...p, title: v.title, format: v.format }), 'Details');
    void patchPlay(id, v, 'Details', detailsBase);
  }

  /** The version the details form was filled from. */
  let detailsBase: number | undefined;
  $effect(() => {
    if (details) detailsBase = untrack(() => row?.version ?? server?.version);
  });

  // Conflict choices
  function choose(theirs: PlayFull) {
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
      theirs = migratePlay(c.data);
    } catch {
      // Still to be settled, so nothing is sent meanwhile: the other two choices work.
      toasts.error("Their version can't be opened here. Keep yours, or save it as a copy.");
      return;
    }
    settling = true;
    editor?.replace(theirs);
    current = theirs;
    server = c;
    rememberPlay(c);
    // Settled on this device before the question goes: left any sooner, it would ask again.
    await within(autosave.takeTheirs(c.version)).catch(() => {});
    settling = false;
    if (conflict === c) conflict = null;
  }
  async function saveCopy() {
    const c = conflict;
    const mine = current;
    conflict = null;
    if (!mine || !meta) return;
    const nid = uuidv7();
    await createPlay(
      { ...meta, title: `${meta.title} (copy)`.slice(0, 80), data: structuredClone(mine) },
      nid,
    );
    // Mine lives on as the copy; this play goes back to theirs.
    if (c) await autosave.takeTheirs(c.version);
    // A full load so the editor starts cleanly on the copy (the outbox already holds the POST).
    location.assign(`/plays/${nid}/edit`);
  }
</script>

<svelte:head><title>Edit {title || 'play'} · Phaseplay</title></svelte:head>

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
  {#if meta}<MetaSheet bind:open={details} value={meta} onsave={saveMeta} />{/if}
  {#if conflict}<ConflictBar
      busy={settling}
      onmine={keepMine}
      ontheirs={takeTheirs}
      oncopy={saveCopy}
    />{/if}
{:else if status === 'missing'}
  <div class="page">
    <EmptyState
      title="Can't open this play"
      body="It may have been deleted, or it isn't saved on this device yet."
    >
      {#snippet action()}<Button href="/playbook">Back to the playbook</Button>{/snippet}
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
