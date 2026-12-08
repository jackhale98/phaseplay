<!--
  Names by reply, for players when the team lets them see who's going (team setting). Laid out like
  the staff board (AvailabilityBoard.svelte) but read-only, with no notes, warnings or "no reply" list.
-->
<script lang="ts">
  import type { TeamEvent } from '@phaseplay/shared';
  import { app } from '#lib/data/app.svelte';
  import { availability } from '#lib/data/selectors';
  import Avatar from '#lib/components/Avatar.svelte';

  let { event }: { event: TeamEvent } = $props();
  const a = $derived(availability(app.snap, event));
  const groups = $derived([
    { key: 'yes', label: 'In', people: a.yes },
    { key: 'maybe', label: 'Maybe', people: a.maybe },
    { key: 'no', label: 'Out', people: a.no },
  ]);
</script>

<section class="who" aria-labelledby="who-h">
  <h2 class="section-title" id="who-h">Who's going</h2>
  {#if !a.yes.length && !a.maybe.length && !a.no.length}
    <p class="subtle">Nobody has replied yet.</p>
  {:else}
    <div class="cols">
      {#each groups as g (g.key)}
        <div class="col {g.key}">
          <h3>
            <span class="dot" aria-hidden="true"></span>{g.label}
            <span class="subtle tnum">{g.people.length}</span>
          </h3>
          {#if g.people.length}
            <ul class="list people">
              {#each g.people as m (m.id)}
                <li class="person">
                  <Avatar name={m.displayName} jersey={m.jersey} size={32} />
                  <span class="nm">{m.displayName}</span>
                </li>
              {/each}
            </ul>
          {:else}
            <p class="subtle empty">Nobody</p>
          {/if}
        </div>
      {/each}
    </div>
  {/if}
</section>

<style>
  .who {
    display: grid;
    gap: var(--s-3);
    margin-top: var(--s-4);
    padding-top: var(--s-3);
    border-top: 1px solid var(--border);
  }
  .cols {
    display: grid;
    gap: var(--s-4);
  }
  @media (min-width: 640px) {
    .cols {
      grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    }
  }
  h3 {
    display: flex;
    align-items: center;
    gap: var(--s-2);
    font-size: var(--t-14);
    font-weight: 700;
    margin: 0 0 var(--s-2);
  }
  .dot {
    width: 10px;
    height: 10px;
    flex: none;
  }
  /* Same shapes as the staff board: in = filled circle, maybe = ring, out = square. */
  .yes .dot {
    border-radius: 50%;
    background: var(--ok);
  }
  .maybe .dot {
    border-radius: 50%;
    border: 2px solid var(--maybe);
  }
  .no .dot {
    border-radius: 2px;
    background: var(--no);
  }
  .people {
    display: grid;
    gap: 2px;
  }
  .person {
    display: flex;
    align-items: center;
    gap: var(--s-3);
    min-height: 44px;
    padding: 4px var(--s-2);
  }
  .nm {
    font-weight: 600;
    font-size: var(--t-14);
  }
  .empty {
    padding: 0 var(--s-2);
  }
</style>
