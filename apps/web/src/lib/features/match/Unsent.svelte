<!-- Say plainly when this device holds entries the server doesn't have, or when what's shown may not
  be the whole log. -->
<script lang="ts">
  import { app } from '#lib/data/app.svelte';
  import { plural } from '#lib/format';
  import Button from '#lib/components/Button.svelte';
  import { IconWarn } from '#lib/icons';
  import type { MatchSession } from './session.svelte';

  let { session }: { session: MatchSession } = $props();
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
        : 'This match may already have entries, so nothing here is certain yet. If this stays, close the app and open it again.'}
      <Button size="sm" onclick={() => session.reread()}>Try again</Button></span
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
  .un :global(svg) {
    flex: none;
    width: 18px;
    height: 18px;
  }
</style>
