<!-- Say plainly when this device holds entries the server doesn't have, or when what's shown may not
  be the whole log. -->
<script lang="ts">
  import { app } from '#lib/data/app.svelte';
  import { plural } from '#lib/format';
  import Button from '#lib/components/Button.svelte';
  import { IconWarn } from '#lib/icons';
  import type { MatchSession } from './session.svelte';

  /** `start`: the next thing to do is start a period, which waits until this is sorted out. */
  let { session, start = false }: { session: MatchSession; start?: boolean } = $props();
  const show = $derived(session.loaded && session.unsent > 0 && !app.demo);
  /** No signal: what's here may not be all of it. */
  const partial = $derived(session.loaded && !session.serverSeen && !app.demo);
</script>

{#if session.localRead === false}
  <div class="un" role="alert">
    <IconWarn /><span
      ><strong>Can't read the match log saved on this device.</strong>
      {session.serverSeen
        ? 'Entries that were never sent may be missing here.'
        : 'This match may already have entries.'}
      If this stays, close the app and open it again.
      {#if start && !session.startAnyway}
        {session.events.length
          ? 'Before starting anyway, check the score and the half are right.'
          : 'Only start anyway if nothing was recorded on this phone.'}
      {/if}
      <span class="do">
        <Button size="sm" onclick={() => session.reread()}>Try again</Button>
        {#if start && !session.startAnyway}
          <Button size="sm" onclick={() => (session.startAnyway = true)}>Start anyway</Button>
        {/if}
      </span></span
    >
  </div>
{:else if show}
  <p class="un" role="status">
    <IconWarn /><span
      ><strong>{plural(session.unsent, 'entry', 'entries')} only on this device.</strong>
      {app.online
        ? 'Keep the app open until they are sent, or others will see an incomplete report.'
        : "They'll be sent when you're back online. Don't sign out before then."}</span
    >
  </p>
{:else if partial}
  <p class="un" role="status">
    <IconWarn /><span
      ><strong>This is the copy on this device.</strong> Entries from other phones may be missing until
      you're back online.</span
    >
  </p>
{/if}

<style>
  .un {
    display: flex;
    align-items: flex-start;
    gap: var(--s-2);
    padding: var(--s-3) var(--s-4);
    margin-bottom: var(--s-4);
    border-radius: var(--r-md);
    background: var(--warn-soft);
    color: var(--warn);
    font-size: var(--t-14);
  }
  .do {
    display: flex;
    flex-wrap: wrap;
    gap: var(--s-2);
    margin-top: var(--s-2);
  }
  .un :global(svg) {
    flex: none;
    width: 18px;
    height: 18px;
  }
</style>
