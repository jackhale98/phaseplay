<!--
  Programme look (docs/design.md §Looks): Home's top spot as a team-colour band with hoops. The title
  in condensed caps, three ruled boxes (day, time, place) and the reply buttons on the band.
-->
<script lang="ts">
  import {
    EVENT_TYPE_LABELS,
    isGame,
    isTimeTbd,
    type PracticePlan,
    type RsvpStatus,
    type TeamEvent,
  } from '@phaseplay/shared';
  import RsvpButtons from '#lib/components/RsvpButtons.svelte';
  import { dayMonth, plural, relDay, time, weekday } from '#lib/format';

  type Props = {
    event: TeamEvent;
    tz: string;
    myStatus: RsvpStatus | null;
    memberId?: string | null;
    teamShort?: string;
    plan?: PracticePlan | null;
  };
  let { event: e, tz, myStatus, memberId = null, teamShort, plan = null }: Props = $props();

  const game = $derived(isGame(e.type));
  const rel = $derived(relDay(e.startsAt, tz));
  const today = $derived(rel === 'Today');
  const kicker = $derived(
    [
      today ? 'Today' : game ? 'Next match' : 'Next up',
      game ? (e.format ?? null) : EVENT_TYPE_LABELS[e.type],
    ]
      .filter(Boolean)
      .join(' · '),
  );
  const dayLabel = $derived(rel === 'Today' || rel === 'Tomorrow' ? rel : weekday(e.startsAt, tz));
  const tbd = $derived(isTimeTbd(e));
  const vs = $derived(e.type === 'match' && !!e.opponent);
</script>

<section class="band" aria-labelledby="band-h">
  <div class="in">
    <p class="kick">{kicker}</p>
    <h2 id="band-h" class="title">
      <a href="/events/{e.id}">
        {#if vs}
          {#if teamShort}<span class="us">{teamShort}</span>{/if}
          <span class="v">v</span>
          {e.opponent}
        {:else}
          {e.title}
        {/if}
      </a>
    </h2>
    {#if e.type !== 'match' && e.opponent}<p class="opp">v {e.opponent}</p>{/if}
    <dl class="facts">
      <div>
        <dt>{dayLabel}</dt>
        <dd class="big tnum">{dayMonth(e.startsAt, tz)}</dd>
      </div>
      <div>
        <dt>{game ? 'Kickoff' : 'Starts'}</dt>
        <dd class="big tnum" class:tbd>{tbd ? 'TBD' : time(e.startsAt, tz)}</dd>
        {#if e.meetAt}<dd class="meet tnum">Meet {time(e.meetAt, tz)}</dd>{/if}
      </div>
      <div>
        <dt>At</dt>
        <dd class="at">{e.locationName ?? 'To be confirmed'}</dd>
      </div>
    </dl>
    {#if plan}
      <a class="plan" href="/practice?event={e.id}"
        ><strong>Plan:</strong>
        {plan.title} · {plural(plan.plannedTotalMin, 'min')}<span aria-hidden="true">→</span></a
      >
    {/if}
    {#if memberId}
      <div class="rs">
        <RsvpButtons eventId={e.id} {memberId} status={myStatus} size="lg" tone="band" />
      </div>
    {/if}
  </div>
  <div class="hoops" aria-hidden="true"></div>
</section>

<style>
  .band {
    background: var(--accent);
    color: var(--on-accent);
  }
  .in {
    padding: var(--s-5) var(--s-5) var(--s-5);
  }
  .kick {
    font-size: var(--t-12);
    font-weight: 700;
    letter-spacing: 0.14em;
    text-transform: uppercase;
  }
  .title {
    margin-top: var(--s-2);
    font-family: var(--font-cond);
    font-weight: 900;
    font-size: clamp(2.75rem, 12vw, 4rem);
    line-height: 0.9;
    letter-spacing: 0;
    text-transform: uppercase;
    overflow-wrap: anywhere;
  }
  .title a {
    color: inherit;
    text-decoration: none;
  }
  .title a:hover {
    text-decoration: underline;
    text-decoration-thickness: 3px;
  }
  .us {
    display: block;
  }
  /* Text on the band stays --on-accent (AA for any team colour); --hoop is only for the stripes. */
  .v {
    font-weight: 800;
  }
  .opp {
    margin-top: var(--s-1);
    font-weight: 700;
  }
  .facts {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    margin: var(--s-4) 0 0;
    border-top: 1px solid color-mix(in srgb, var(--on-accent) 55%, transparent);
    border-bottom: 1px solid color-mix(in srgb, var(--on-accent) 55%, transparent);
  }
  .facts > div {
    min-width: 0;
    padding: var(--s-2) 0 var(--s-2) var(--s-3);
    border-left: 1px solid color-mix(in srgb, var(--on-accent) 55%, transparent);
  }
  .facts > div:first-child {
    padding-left: 0;
    border-left: 0;
  }
  dt {
    font-size: 0.6875rem;
    font-weight: 700;
    letter-spacing: 0.12em;
    text-transform: uppercase;
  }
  dd {
    margin: 0;
  }
  .big {
    font-family: var(--font-cond);
    font-weight: 900;
    font-size: 1.75rem;
    line-height: 1.1;
    text-transform: uppercase;
    white-space: nowrap;
  }
  .meet {
    font-size: var(--t-12);
    font-weight: 600;
  }
  .at {
    margin-top: 4px;
    font-weight: 700;
    font-size: var(--t-14);
    line-height: 1.2;
    overflow-wrap: anywhere;
  }
  .plan {
    display: flex;
    gap: var(--s-1);
    align-items: center;
    min-height: 44px;
    border-bottom: 1px solid color-mix(in srgb, var(--on-accent) 55%, transparent);
    color: inherit;
    text-decoration: none;
    font-size: var(--t-14);
  }
  .plan span {
    margin-left: auto;
  }
  .plan:hover {
    text-decoration: underline;
  }
  .rs {
    margin-top: var(--s-4);
  }
  .band :focus-visible {
    outline-color: var(--on-accent);
  }
  .hoops {
    height: 18px;
    background: repeating-linear-gradient(
      180deg,
      var(--hoop) 0 6px,
      var(--accent) 6px 12px,
      var(--hoop) 12px 18px
    );
  }
  /* Edge to edge on phones (Home's .page gutter). */
  @media (max-width: 767px) {
    .band {
      margin-inline: calc(-1 * var(--s-4));
    }
  }
  @media (min-width: 768px) {
    .in {
      padding: var(--s-6) var(--s-8);
    }
  }
</style>
