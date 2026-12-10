<!--
  Programme look: the compact strip under Home's band, so the next game (on a practice day) or the
  next practice (in match week) never drops off Home.
-->
<script lang="ts">
  import { isGame, isTimeTbd, type RsvpStatus, type TeamEvent } from '@phaseplay/shared';
  import { dayMonth, time } from '#lib/format';

  type Props = { event: TeamEvent; tz: string; myStatus: RsvpStatus | null; teamShort?: string };
  let { event: e, tz, myStatus, teamShort }: Props = $props();

  const game = $derived(isGame(e.type));
  const when = $derived(
    `${dayMonth(e.startsAt, tz)} · ${isTimeTbd(e) ? 'Time TBD' : time(e.startsAt, tz)}`,
  );
  const answer = $derived(
    myStatus === 'yes'
      ? "You're in"
      : myStatus === 'maybe'
        ? 'Maybe'
        : myStatus === 'no'
          ? "You're out"
          : 'Reply',
  );
  const vs = $derived(e.type === 'match' && !!e.opponent);
</script>

<a class="strip" href="/events/{e.id}">
  <span class="top">
    <span>{game ? 'Next match' : 'Next practice'} · {when}</span>
    <span class="ans">{answer}</span>
  </span>
  <span class="t">
    {#if vs}{teamShort ? `${teamShort} ` : ''}<span class="v">v</span>
      {e.opponent}{:else}{e.title}{/if}
  </span>
</a>

<style>
  .strip {
    display: block;
    margin-top: var(--s-5);
    padding: var(--s-2) 0 var(--s-3);
    border-top: 5px solid var(--accent);
    border-bottom: 1px solid var(--rule);
    color: var(--text);
    text-decoration: none;
  }
  .strip:hover .t {
    text-decoration: underline;
  }
  .top {
    display: flex;
    justify-content: space-between;
    gap: var(--s-3);
    font-size: 0.6875rem;
    font-weight: 700;
    letter-spacing: 0.12em;
    text-transform: uppercase;
  }
  .ans {
    white-space: nowrap;
  }
  .t {
    display: block;
    margin-top: 4px;
    font-family: var(--font-cond);
    font-weight: 900;
    font-size: 1.875rem;
    line-height: 1;
    text-transform: uppercase;
    overflow-wrap: anywhere;
  }
  .v {
    color: var(--accent-text);
  }
</style>
