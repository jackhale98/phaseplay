<!-- Card: pick the team (and our player), then Yellow or Red records it. -->
<script lang="ts">
  import { formatClock, type SinBin } from '@phaseplay/shared';
  import Button from '#lib/components/Button.svelte';
  import Sheet from '#lib/components/Sheet.svelte';
  import Segmented from '#lib/components/Segmented.svelte';
  import { memberName } from '#lib/data/selectors';
  import { buzz } from '#lib/haptics';
  import { toasts } from '#lib/stores/toast.svelte';
  import PlayerPicker from './PlayerPicker.svelte';
  import type { RecCtx } from './ctx';
  import { once } from './once';

  type Props = { open: boolean; at: number; ctx: RecCtx };
  let { open = $bindable(), at, ctx }: Props = $props();

  let team = $state<'us' | 'them'>('them');
  let player = $state<string | null>(null);

  $effect(() => {
    if (open) {
      team = 'them';
      player = null;
    }
  });

  const sinBin = $derived(Math.round(ctx.cfg.sinBinMs / 60e3));
  const redNote = $derived(
    ctx.cfg.redCardMode === 'replace_after_20'
      ? 'Red: replaced after 20 minutes'
      : 'Red: off for the rest of the match',
  );

  const card = once(async (colour: 'yellow' | 'red') => {
    await ctx.session.record(
      {
        kind: 'card',
        team,
        colour,
        playerId: team === 'us' ? player : null,
        ...(colour === 'red' ? { mode: ctx.cfg.redCardMode } : {}),
      },
      at,
    );
    buzz([20, 40, 20]);
    const who = team === 'us' && player ? ` for ${memberName(ctx.snap, player)}` : '';
    ctx.announce(
      `${colour === 'yellow' ? 'Yellow' : 'Red'} card${who}${team === 'them' ? `, ${ctx.opponent}` : ''}. ${colour === 'yellow' ? `${sinBin} minute sin bin started` : ''}`,
    );
    open = false;
  });

  const inBin = $derived(ctx.state.sinBins.filter((b) => b.colour === 'yellow'));
  const whoIn = (b: SinBin) =>
    b.team === 'them'
      ? ctx.opponent
      : b.playerId
        ? memberName(ctx.snap, b.playerId)
        : `${ctx.us} player`;

  /** The same card, now red: a correction to the yellow, so it stays one card and one player off. */
  const upgrade = once(async (b: SinBin) => {
    const { session, announce } = ctx;
    const card = ctx.state.log.find((e) => e.id === b.cardId);
    if (!card) return;
    const who = whoIn(b);
    await session.edit(card, { patch: { colour: 'red', mode: ctx.cfg.redCardMode } });
    buzz([20, 40, 20]);
    announce(`Yellow card upgraded to red, ${who}`);
    toasts.undo(
      `Upgraded to red: ${who}`,
      () => void session.edit(card, { patch: { colour: 'yellow' } }),
    );
    open = false;
  });
</script>

<Sheet
  bind:open
  title="Card"
  description="At {formatClock(at - ctx.offset)} · sin bin {sinBin} min on the game clock"
  size="md"
>
  <div class="stack">
    {#if inBin.length}
      <section class="binned" aria-label="In the sin bin">
        {#each inBin as b (b.cardId)}
          <div class="row">
            <span class="grow">
              <strong>{whoIn(b)}</strong>
              <small class="muted tnum">yellow at {formatClock(b.issuedGameMs - ctx.offset)}</small>
            </span>
            <Button size="sm" onclick={() => upgrade(b)}
              >Upgrade to red<span class="sr-only">, {whoIn(b)}</span></Button
            >
          </div>
        {/each}
      </section>
    {/if}
    <Segmented
      label="Which team"
      bind:value={team}
      options={[
        { value: 'them', label: ctx.opponent },
        { value: 'us', label: ctx.us },
      ]}
    />
    {#if team === 'us'}
      <PlayerPicker
        ids={ctx.state.playing}
        shirt={ctx.lineup.shirt}
        snap={ctx.snap}
        label="Who"
        bind:value={player}
        empty="No team sheet, so the player won't be named."
      />
    {/if}
    <div class="cards">
      <button type="button" class="cb yellow" onclick={() => card('yellow')}>
        <span class="swatch" aria-hidden="true"></span>Yellow card
      </button>
      <button type="button" class="cb red" onclick={() => card('red')}>
        <span class="swatch" aria-hidden="true"></span>Red card
      </button>
    </div>
    <p class="subtle">{redNote}.</p>
  </div>
</Sheet>

<style>
  .binned {
    display: flex;
    flex-direction: column;
    gap: var(--s-2);
    padding: var(--s-3);
    border-radius: var(--r-md);
    background: var(--info-soft);
  }
  .binned small {
    display: block;
  }
  .cards {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--s-2);
  }
  .cb {
    display: flex;
    align-items: center;
    gap: var(--s-3);
    min-height: 72px;
    padding: 0 var(--s-4);
    border: 1px solid var(--border-strong);
    border-radius: var(--r-md);
    background: var(--surface);
    font-weight: 750;
    font-size: var(--t-16);
  }
  .cb:hover {
    background: var(--surface-2);
  }
  .swatch {
    width: 22px;
    height: 30px;
    border-radius: 3px;
    box-shadow: var(--e-1);
    transform: rotate(-8deg);
  }
  .yellow .swatch {
    background: #f5c518;
  }
  .red .swatch {
    background: #d92d20;
  }
</style>
