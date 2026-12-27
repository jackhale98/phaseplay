<!--
  One group's drill during a live session: its coaching points and an on-demand diagram and photos.
  Split slots render one of these per group, so every group's diagram is a tap away.
-->
<script lang="ts">
  import type { DrillFull, DrillMeta } from '@phaseplay/shared';
  import Button from '#lib/components/Button.svelte';
  import { IconImage } from '#lib/icons';
  import { app } from '#lib/data/app.svelte';
  import DrillPreview from './DrillPreview.svelte';
  import Pictures from '#lib/features/media/Pictures.svelte';
  import { fetchDrill } from './store';

  type Props = {
    drill: DrillMeta;
    /** Group name when the slot is split ("Forwards"); omitted for the whole squad. */
    group?: string;
    mine?: boolean;
  };
  let { drill, group, mine = false }: Props = $props();

  let show = $state(false);
  let full = $state.raw<DrillFull | null>(null);
  // Only what identifies the drill: the runner's clock hands us a new `drill` object four times a
  // second, and loading on each one tore the diagram down and drew it again (it flickered).
  const id = $derived(drill.id);
  const version = $derived(drill.version);
  const wanted = $derived(show && drill.hasDiagram);
  $effect(() => {
    if (!wanted || !app.teamId) return;
    let alive = true;
    // A newer version replaces the diagram when it arrives; until then the old one stays up.
    void fetchDrill(app.teamId, id, version).then((x) => alive && x && (full = x));
    return () => {
      alive = false;
    };
  });
  const photos = $derived(drill.media);
  const showing = $derived(
    [drill.hasDiagram && 'diagram', photos?.length && 'photos'].filter(Boolean).join(' and '),
  );
  const what = $derived(group ? `${group}: ${drill.title}` : drill.title);
</script>

<section class="rd" class:grouped={!!group} aria-label={what}>
  {#if group}
    <h2 class="gh">
      {group}{#if mine}<span class="you"> · You</span>{/if}<span class="dt"> · {drill.title}</span>
    </h2>
  {/if}
  {#if drill.coachingPoints.length}
    {#if !group}<h2 class="cp-h">Coaching points</h2>{/if}
    <ul class="cp" aria-label="Coaching points{group ? ` for ${group}` : ''}">
      {#each drill.coachingPoints.slice(0, 5) as p (p)}<li>{p}</li>{/each}
    </ul>
  {/if}
  {#if showing}
    <Button variant="ghost" aria-pressed={show} onclick={() => (show = !show)}
      >{#snippet icon()}<IconImage />{/snippet}{show ? 'Hide' : 'Show'}
      {showing}<span class="sr-only">{group ? ` for ${group}` : ''}</span></Button
    >
    {#if show}
      {#if !drill.hasDiagram}<!-- photos only -->{:else if full?.id === id && full.diagram}
        <DrillPreview play={full.diagram} playing label="Diagram: {what}" height="240px" />
      {:else}
        <div class="dg-sk" aria-busy="true"></div>
      {/if}
      {#if photos?.length}<Pictures media={photos} title={drill.title} noun="photo" />{/if}
    {/if}
  {/if}
</section>

<style>
  .rd {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: var(--s-2);
  }
  .rd > :global(*:not(button)) {
    align-self: stretch;
  }
  .grouped {
    padding-top: var(--s-3);
    border-top: 1px solid var(--border);
  }
  .gh {
    font-size: var(--t-16);
    margin: 0;
  }
  .you {
    color: var(--accent);
  }
  .dt {
    color: var(--text-2);
    font-weight: 600;
  }
  .cp-h {
    font-size: var(--t-16);
    margin: var(--s-2) 0 0;
  }
  .cp {
    margin: 0;
    padding-left: var(--s-5);
    display: flex;
    flex-direction: column;
    gap: var(--s-1);
    font-size: var(--t-16);
  }
  .dg-sk {
    height: 240px;
    border-radius: var(--r-md);
    background: var(--surface-2);
  }
</style>
