<!-- Set piece and other tallies: every tap counts straight away and the sheet stays open. -->
<script lang="ts">
  import type { TallyKind } from '@phaseplay/shared';
  import Sheet from '#lib/components/Sheet.svelte';
  import Button from '#lib/components/Button.svelte';
  import { buzz } from '#lib/haptics';
  import PlayerPicker from './PlayerPicker.svelte';
  import { TALLY_LABELS, ballLabel } from './lineup';
  import type { RecCtx } from './ctx';

  type Props = { open: boolean; ctx: RecCtx };
  let { open = $bindable(), ctx }: Props = $props();

  type Ball = 'us' | 'them';
  type Row = {
    name: string;
    won: TallyKind;
    lost: TallyKind;
    ball?: Ball;
    wonLabel?: string;
    lostLabel?: string;
  };
  const BALLS: Ball[] = ['us', 'them'];
  const ROWS: Row[] = [
    ...BALLS.map((ball): Row => ({
      name: 'Lineouts',
      won: 'lineout_won',
      lost: 'lineout_lost',
      ball,
    })),
    ...BALLS.map((ball): Row => ({ name: 'Scrums', won: 'scrum_won', lost: 'scrum_lost', ball })),
    { name: 'Turnovers', won: 'turnover_won', lost: 'turnover_lost', lostLabel: 'Conceded' },
    {
      name: 'Tackles',
      won: 'tackle',
      lost: 'missed_tackle',
      wonLabel: 'Made',
      lostLabel: 'Missed',
    },
  ];

  let byPlayer = $state(false);
  let tackler = $state<string | null>(null);
  function count(k: TallyKind, ball?: Ball) {
    if (!ball) return ctx.state.tallies[k] ?? 0;
    const by = ctx.state.setPiece[k.startsWith('lineout') ? 'lineout' : 'scrum'][ball];
    return k.endsWith('_won') ? by.won : by.lost;
  }
  const label = (k: TallyKind, ball?: Ball) =>
    [TALLY_LABELS[k], ballLabel(k, ball)?.toLowerCase()].filter(Boolean).join(', ');

  async function add(k: TallyKind, ball?: Ball) {
    const pid = (k === 'tackle' || k === 'missed_tackle') && byPlayer ? tackler : null;
    await ctx.session.record({
      kind: 'tally',
      tally: k,
      playerId: pid,
      ...(ball ? { ball } : {}),
    });
    buzz(8);
    ctx.announce(`${label(k, ball)}, ${count(k, ball)} so far`);
  }
</script>

<Sheet
  bind:open
  title="Tallies"
  description="Each tap counts. Won and lost are from your side, whichever team had the ball."
  size="lg"
>
  <div class="stack">
    <ul class="list pairs">
      {#each ROWS as p (p.name + (p.ball ?? ''))}
        <li>
          <span class="nm"
            >{p.name}{#if p.ball}<small>{ballLabel(p.won, p.ball)}</small>{/if}</span
          >
          <button
            type="button"
            class="tb won"
            onclick={() => add(p.won, p.ball)}
            aria-label="{label(p.won, p.ball)}, {count(p.won, p.ball)} so far"
          >
            <span>{p.wonLabel ?? 'Won'}</span><strong class="tnum">{count(p.won, p.ball)}</strong>
          </button>
          <button
            type="button"
            class="tb lost"
            onclick={() => add(p.lost, p.ball)}
            aria-label="{label(p.lost, p.ball)}, {count(p.lost, p.ball)} so far"
          >
            <span>{p.lostLabel ?? 'Lost'}</span><strong class="tnum">{count(p.lost, p.ball)}</strong
            >
          </button>
        </li>
      {/each}
    </ul>
    {#if byPlayer}
      <PlayerPicker
        ids={ctx.state.playing}
        shirt={ctx.lineup.shirt}
        snap={ctx.snap}
        label="Tackles go to"
        bind:value={tackler}
      />
    {:else}
      <Button variant="ghost" size="sm" onclick={() => (byPlayer = true)}
        >Count tackles per player</Button
      >
    {/if}
  </div>
</Sheet>

<style>
  .pairs {
    display: flex;
    flex-direction: column;
    gap: var(--s-2);
  }
  .pairs li {
    display: grid;
    grid-template-columns: minmax(80px, 1fr) minmax(0, 1.2fr) minmax(0, 1.2fr);
    gap: var(--s-2);
    align-items: center;
  }
  .nm {
    font-weight: 700;
    line-height: 1.25;
  }
  .nm small {
    display: block;
    font-size: var(--t-12);
    font-weight: 500;
    color: var(--text-2);
  }
  .tb {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--s-2);
    min-height: 56px;
    padding: 0 var(--s-4);
    border: 1px solid var(--border);
    border-radius: var(--r-md);
    background: var(--surface-2);
    font-weight: 650;
  }
  .tb strong {
    font-size: var(--t-20);
  }
  .won {
    background: var(--ok-soft);
    border-color: transparent;
  }
  .lost {
    background: var(--danger-soft);
    border-color: transparent;
  }
  .tb:active {
    transform: scale(0.98);
  }
</style>
