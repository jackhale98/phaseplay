/**
 * Sideline match mode (PLAN.md M6). The match is an append-only log of events; every derived
 * value (clock, score, players on field, sin bins, minutes played) is a pure function of the log.
 * Corrections are new events (`edit`, `void`) that supersede earlier ones, so sync never conflicts.
 *
 * Two measures of time, never mixed:
 * - `gameMs`, the clock people read. As in rugby, the second half starts again from the half length
 *   whatever happened before it, so 41:00 can be first-half added time or early second half.
 * - `playMs`, time actually played: the periods end to end at their real lengths. Order, sin bins,
 *   20-minute reds and minutes played all use this one, so a half can overrun or end early.
 */
import * as v from 'valibot';
import { Id, Millis } from './common';
import {
  DEFAULT_POINTS,
  PENALTY_OFFENCES,
  PENALTY_OUTCOMES,
  RULES,
  type Format,
  type ScoringValues,
} from './rugby';

/**
 * Periods per match log. A normal match uses 2; a 7s tournament event records consecutive games
 * as period pairs (1–2, 3–4, …), so 12 periods allow a 6-game tournament day.
 */
export const MAX_PERIODS = 12;
/** Red cards in the 20-minute replacement law trial: a replacement may come on after this long. */
export const RED_REPLACE_MS = 20 * 60e3;

export const SCORE_TYPES = [
  'try',
  'conversion',
  'conversion_miss',
  'penalty_goal',
  'penalty_goal_miss',
  'drop_goal',
  'penalty_try',
] as const;
export type ScoreType = (typeof SCORE_TYPES)[number];
export const SCORE_LABELS: Record<ScoreType, string> = {
  try: 'Try',
  conversion: 'Conversion',
  conversion_miss: 'Conversion missed',
  penalty_goal: 'Penalty goal',
  penalty_goal_miss: 'Penalty missed',
  drop_goal: 'Drop goal',
  penalty_try: 'Penalty try',
};

export const STOPPAGE_REASONS = ['injury', 'referee', 'review', 'other'] as const;
export const STOPPAGE_LABELS: Record<(typeof STOPPAGE_REASONS)[number], string> = {
  injury: 'Injury stoppage',
  referee: 'Referee time off',
  review: 'Review',
  other: 'Other',
};

export const TALLY_KINDS = [
  'lineout_won',
  'lineout_lost',
  'scrum_won',
  'scrum_lost',
  'turnover_won',
  'turnover_lost',
  // No longer offered, but matches recorded before still have them.
  'restart_won',
  'restart_lost',
  'tackle',
  'missed_tackle',
] as const;
export type TallyKind = (typeof TALLY_KINDS)[number];
export const SET_PIECES = ['lineout', 'scrum'] as const;
export type SetPiece = (typeof SET_PIECES)[number];
/** By whose ball it was; `unknown` is for entries from before that was asked. */
export type SetPieceTally = Record<'us' | 'them' | 'unknown', { won: number; lost: number }>;

const Side = v.picklist(['us', 'them']);
const Pid = v.optional(v.nullable(Id));
const Zone = v.optional(
  v.nullable(
    v.object({
      x: v.pipe(v.number(), v.minValue(0), v.maxValue(1)),
      y: v.pipe(v.number(), v.minValue(0), v.maxValue(1)),
    }),
  ),
);

export const MatchPayload = v.variant('kind', [
  v.object({
    kind: v.literal('period_start'),
    period: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(MAX_PERIODS)),
  }),
  v.object({
    kind: v.literal('period_end'),
    period: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(MAX_PERIODS)),
  }),
  v.object({ kind: v.literal('time_off'), reason: v.picklist(STOPPAGE_REASONS) }),
  v.object({ kind: v.literal('time_on') }),
  v.object({ kind: v.literal('score'), team: Side, type: v.picklist(SCORE_TYPES), playerId: Pid }),
  v.object({
    kind: v.literal('penalty'),
    side: v.picklist(['for', 'against']),
    offence: v.optional(v.nullable(v.picklist(PENALTY_OFFENCES))),
    playerId: Pid,
    zone: Zone,
    outcome: v.optional(v.nullable(v.picklist(PENALTY_OUTCOMES))),
  }),
  v.object({
    kind: v.literal('card'),
    team: Side,
    colour: v.picklist(['yellow', 'red']),
    playerId: Pid,
    mode: v.optional(v.picklist(['permanent', 'replace_after_20'])),
  }),
  v.object({ kind: v.literal('card_return'), cardId: v.string() }),
  v.object({
    kind: v.literal('sub'),
    team: v.literal('us'),
    offId: Id,
    onId: Id,
    type: v.picklist(['tactical', 'temporary']),
  }),
  v.object({ kind: v.literal('sub_return'), subId: v.string() }),
  v.object({
    kind: v.literal('tally'),
    tally: v.picklist(TALLY_KINDS),
    playerId: Pid,
    /** Whose lineout (throw) or scrum (put-in) it was. Won and lost are always from our side. */
    ball: v.optional(v.nullable(Side)),
  }),
  v.object({
    kind: v.literal('edit'),
    supersedesId: v.string(),
    gameMs: v.optional(Millis),
    patch: v.optional(v.record(v.string(), v.unknown())),
  }),
  v.object({ kind: v.literal('void'), supersedesId: v.string() }),
]);
export type MatchPayload = v.InferOutput<typeof MatchPayload>;
export type MatchKind = MatchPayload['kind'];

export const MatchEventInput = v.object({
  id: Id,
  seq: v.pipe(v.number(), v.integer(), v.minValue(0)),
  payload: MatchPayload,
  gameMs: Millis,
  wallAt: Millis,
});
export type MatchEventInput = v.InferOutput<typeof MatchEventInput>;

export const MatchAppend = v.object({
  events: v.pipe(v.array(MatchEventInput), v.minLength(1), v.maxLength(500)),
});

export type MatchEvent = MatchEventInput & {
  createdBy?: string;
  createdAt?: number;
  /** Set by `effectiveLog`: someone corrected this entry's time. Never stored or sent. */
  timeCorrected?: boolean;
};

export type MatchConfig = {
  format: Format;
  halfMs: number;
  sinBinMs: number;
  replacements: number;
  points: ScoringValues;
  redCardMode: 'permanent' | 'replace_after_20';
  /** member ids, slot order: starters first, then bench. */
  starters: string[];
  bench: string[];
};

export function matchConfig(
  format: Format,
  settings: {
    halfMinutes?: number | undefined;
    sinBinMinutes?: number | undefined;
    replacements?: number | undefined;
    points?: ScoringValues | undefined;
    redCardMode?: 'permanent' | 'replace_after_20' | undefined;
  } | null,
  lineup: { starters: string[]; bench: string[] } = { starters: [], bench: [] },
): MatchConfig {
  const r = RULES[format];
  return {
    format,
    halfMs: (settings?.halfMinutes ?? r.halfMinutes) * 60e3,
    sinBinMs: (settings?.sinBinMinutes ?? r.sinBinMinutes) * 60e3,
    replacements: settings?.replacements ?? r.defaultReplacements,
    points: settings?.points ?? DEFAULT_POINTS,
    redCardMode: settings?.redCardMode ?? 'permanent',
    starters: lineup.starters,
    bench: lineup.bench,
  };
}

/**
 * The voids in force on an entry. A void can itself be voided: that is how a removed entry is put
 * back, keeping its id, so returns and corrections that refer to it still do.
 */
export function activeVoids(events: MatchEvent[], id: string): MatchEvent[] {
  const byTarget = new Map<string, MatchEvent[]>();
  for (const e of events)
    if (e.payload.kind === 'void') {
      const t = e.payload.supersedesId;
      byTarget.set(t, [...(byTarget.get(t) ?? []), e]);
    }
  return voidsOn(byTarget, id, new Set());
}

function voidsOn(byTarget: Map<string, MatchEvent[]>, id: string, seen: Set<string>): MatchEvent[] {
  if (seen.has(id)) return [];
  const path = new Set(seen).add(id);
  return (byTarget.get(id) ?? []).filter((e) => !voidsOn(byTarget, e.id, path).length);
}

/**
 * Resolve edits and voids: returns the effective log, ordered by (wallAt, seq, id), i.e. as
 * recorded. `reduceMatch` puts it in match order, which needs the clock.
 */
export function effectiveLog(events: MatchEvent[]): MatchEvent[] {
  const sorted = [...events].sort(byOrder);
  const voids = new Map<string, MatchEvent[]>();
  const edits = new Map<string, MatchEvent[]>();
  for (const e of sorted) {
    if (e.payload.kind === 'void')
      voids.set(e.payload.supersedesId, [...(voids.get(e.payload.supersedesId) ?? []), e]);
    if (e.payload.kind === 'edit')
      edits.set(e.payload.supersedesId, [...(edits.get(e.payload.supersedesId) ?? []), e]);
  }
  const out: MatchEvent[] = [];
  for (const e of sorted) {
    if (e.payload.kind === 'void' || e.payload.kind === 'edit') continue;
    if (voidsOn(voids, e.id, new Set()).length) continue;
    let cur = e;
    for (const ed of edits.get(e.id) ?? []) {
      if (ed.payload.kind !== 'edit') continue;
      const patch = (ed.payload.patch ?? {}) as Record<string, unknown>;
      const merged = { ...cur.payload, ...patch, kind: cur.payload.kind } as MatchPayload;
      const parsed = v.safeParse(MatchPayload, merged);
      cur = {
        ...cur,
        payload: parsed.success ? parsed.output : cur.payload,
        gameMs: ed.payload.gameMs ?? cur.gameMs,
        ...(ed.payload.gameMs === undefined ? {} : { timeCorrected: true }),
      };
    }
    out.push(cur);
  }
  return out;
}

function byOrder(a: MatchEvent, b: MatchEvent) {
  return a.wallAt - b.wallAt || a.seq - b.seq || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}
function isClock(e: MatchEvent) {
  const k = e.payload.kind;
  return k === 'period_start' || k === 'period_end' || k === 'time_off' || k === 'time_on';
}
export type Stoppage = {
  reason: string;
  startWall: number;
  endWall: number | null;
  gameMs: number;
  period: number;
};

export type ClockState = {
  period: number;
  /** true while a period has started, not ended, and time is on. */
  running: boolean;
  inPeriod: boolean;
  timeOff: boolean;
  /** The clock people read: each period starts again at (period - 1) × half length. */
  gameMs: number;
  /** Time actually played in this log: the periods end to end at their real lengths. */
  playMs: number;
  /** wall time since the first period_start, ignoring time off. */
  realElapsedMs: number;
  periodsEnded: number[];
  stoppages: Stoppage[];
};

/** One half as it was actually played. */
type Period = {
  period: number;
  start: MatchEvent;
  /** `playMs` when it kicked off: the real lengths of the periods before it. */
  startPlayMs: number;
  /** Real length on the game clock; null while it is still being played. */
  lengthMs: number | null;
};

/** Walk the clock events (in recorded order) once; everything about time derives from this. */
function walkClock(log: MatchEvent[], halfMs: number, until = Infinity) {
  const periods: Period[] = [];
  /** Clock event id → `playMs`. */
  const playAt = new Map<string, number>();
  let inPeriod = false;
  let timeOff = false;
  let runStart = 0;
  let accumulated = 0;
  let firstStart: number | null = null;
  const ended: number[] = [];
  const stoppages: Stoppage[] = [];
  const endPeriod = (cur: Period, lengthMs: number) => {
    cur.lengthMs = lengthMs;
    // A shortened period takes the clock events inside it along, so none lands in the next one.
    const end = cur.startPlayMs + lengthMs;
    for (const [id, at] of playAt) if (at > end) playAt.set(id, end);
  };
  const elapsed = (at: number) => accumulated + (inPeriod && !timeOff ? at - runStart : 0);
  for (const e of log.filter(isClock).sort(byOrder)) {
    if (e.wallAt > until) break;
    const p = e.payload;
    let cur = periods.at(-1);
    if (p.kind === 'period_start') {
      // No whistle for the last period (missed or removed): take it as at most a normal half.
      // When two devices start the same period this closes the few seconds between the two taps,
      // which were played, and carries on: the shown clock restarts but no time is lost.
      if (cur && cur.lengthMs === null) endPeriod(cur, Math.min(elapsed(e.wallAt), halfMs));
      cur = {
        period: p.period,
        start: e,
        startPlayMs: cur ? cur.startPlayMs + (cur.lengthMs ?? 0) : 0,
        lengthMs: null,
      };
      periods.push(cur);
      inPeriod = true;
      timeOff = false;
      runStart = e.wallAt;
      accumulated = 0;
      firstStart ??= e.wallAt;
    } else if (p.kind === 'period_end' && inPeriod && cur && p.period >= cur.period) {
      // Not one for an earlier period: a phone that missed the restart can still send that. A later
      // one does end it (the half-time entries were removed).
      // A whistle tapped late (or early) is put right by correcting its time in the log.
      accumulated = e.timeCorrected
        ? Math.max(0, e.gameMs - base(p.period, halfMs))
        : elapsed(e.wallAt);
      endPeriod(cur, accumulated);
      closeStoppage(stoppages, e.wallAt);
      inPeriod = false;
      timeOff = false;
      ended.push(p.period);
    } else if (p.kind === 'time_off' && inPeriod && !timeOff && cur) {
      accumulated = elapsed(e.wallAt);
      timeOff = true;
      stoppages.push({
        reason: p.reason,
        startWall: e.wallAt,
        endWall: null,
        gameMs: e.timeCorrected ? e.gameMs : base(cur.period, halfMs) + accumulated,
        period: cur.period,
      });
    } else if (p.kind === 'time_on' && inPeriod && timeOff) {
      timeOff = false;
      runStart = e.wallAt;
      closeStoppage(stoppages, e.wallAt);
    }
    playAt.set(e.id, (cur?.startPlayMs ?? 0) + elapsed(e.wallAt));
  }
  return { periods, playAt, inPeriod, timeOff, firstStart, ended, stoppages, elapsed };
}

/**
 * Which period an entry belongs to, and when in the match it happened. Its clock reading alone
 * can't say (41:00 happens twice when the first half overruns), so it belongs to the period it was
 * recorded in. The exception is a time that can't be in that period: before it began, or corrected
 * to after it ended (an unsynced device can run past the whistle, so only a correction moves on).
 */
function placeEntry(e: MatchEvent, periods: Period[], halfMs: number) {
  if (!periods.length) return { period: 1, playMs: e.gameMs };
  let i = Math.max(
    0,
    periods.findLastIndex((p) => byOrder(p.start, e) <= 0),
  );
  while (i > 0 && e.gameMs < base(periods[i]!.period, halfMs)) i -= 1;
  if (e.timeCorrected)
    for (let next = periods[i + 1]; next; next = periods[i + 1]) {
      const cur = periods[i]!;
      const past = e.gameMs - base(cur.period, halfMs) > (cur.lengthMs ?? Infinity);
      if (!past || e.gameMs < base(next.period, halfMs)) break;
      i += 1;
    }
  const p = periods[i]!;
  const into = Math.max(0, e.gameMs - base(p.period, halfMs));
  return {
    period: p.period,
    playMs: p.startPlayMs + Math.min(into, p.lengthMs ?? Infinity),
  };
}

/**
 * Derive the game clock at wall time `now` from clock events. Never uses interval ticks, so it
 * survives screen lock and restarts. Each period starts at (period-1) × halfMs on the game clock.
 */
export function clockAt(
  log: MatchEvent[],
  cfg: Pick<MatchConfig, 'halfMs'>,
  now: number,
): ClockState {
  const w = walkClock(log, cfg.halfMs, now);
  const cur = w.periods.at(-1);
  const live = w.elapsed(now);
  return {
    period: cur?.period ?? 0,
    running: w.inPeriod && !w.timeOff,
    inPeriod: w.inPeriod,
    timeOff: w.timeOff,
    gameMs: cur ? base(cur.period, cfg.halfMs) + live : 0,
    playMs: cur ? cur.startPlayMs + live : 0,
    realElapsedMs: w.firstStart === null ? 0 : now - w.firstStart,
    periodsEnded: w.ended,
    stoppages: w.stoppages,
  };
}

function base(period: number, halfMs: number) {
  return Math.max(0, period - 1) * halfMs;
}
function closeStoppage(s: Stoppage[], at: number) {
  const last = s[s.length - 1];
  if (last && last.endWall === null) last.endWall = at;
}

export type SinBin = {
  cardId: string;
  team: 'us' | 'them';
  playerId: string | null;
  colour: 'yellow' | 'red';
  issuedGameMs: number;
  /** remaining playing time; 0 means due back (awaiting the "return player" prompt). */
  remainingMs: number;
  permanent: boolean;
};

export type MatchState = {
  clock: ClockState;
  score: { us: number; them: number };
  /** score after each scoring event, for the progression chart. */
  progression: {
    gameMs: number;
    /** Where to draw it: like `gameMs`, with first-half added time held at half time. */
    chartMs: number;
    us: number;
    them: number;
    eventId: string;
  }[];
  onField: { us: number; them: number };
  sinBins: SinBin[];
  penalties: {
    for: number;
    against: number;
    byPeriod: Record<number, { for: number; against: number }>;
  };
  penaltiesByOffence: Record<string, number>;
  tallies: Partial<Record<TallyKind, number>>;
  /** Lineouts and scrums again, split by whose ball it was. */
  setPiece: Record<SetPiece, SetPieceTally>;
  /** member id → ms on field (time actually played). */
  minutesPlayed: Record<string, number>;
  /** member ids currently on the field (us). */
  playing: string[];
  bench: string[];
  replacementsUsed: number;
  /** The effective log in match order. */
  log: MatchEvent[];
  /** Event id → the period it counts in (its clock reading alone can't say). */
  periodOf: Record<string, number>;
};

const SCORING: Record<ScoreType, keyof ScoringValues | null> = {
  try: 'try',
  conversion: 'conversion',
  conversion_miss: null,
  penalty_goal: 'penalty_goal',
  penalty_goal_miss: null,
  drop_goal: 'drop_goal',
  penalty_try: 'penalty_try',
};

export function pointsFor(type: ScoreType, points: ScoringValues): number {
  const k = SCORING[type];
  return k ? points[k] : 0;
}

export function reduceMatch(events: MatchEvent[], cfg: MatchConfig, now: number): MatchState {
  const effective = effectiveLog(events);
  const clock = clockAt(effective, cfg, now);
  const playNow = clock.playMs;
  // Placed from the whole log, not just up to `now`, so an entry's place never moves with the clock.
  const { periods, playAt } = walkClock(effective, cfg.halfMs);
  const entries = effective
    .map((e) => {
      const placed = placeEntry(e, periods, cfg.halfMs);
      const own = e.payload.kind === 'period_start' || e.payload.kind === 'period_end';
      return {
        e,
        period: own ? (e.payload as { period: number }).period : placed.period,
        // Clock events sit where the clock itself puts them.
        at: playAt.get(e.id) ?? placed.playMs,
        // Corrected into this period: before its last whistle, though it was tapped after it.
        early: !!e.timeCorrected && e.payload.kind !== 'period_end',
      };
    })
    .sort(
      (a, b) =>
        a.at - b.at ||
        a.period - b.period ||
        Number(b.early) - Number(a.early) ||
        byOrder(a.e, b.e),
    );
  const starters = RULES[cfg.format].starters;
  const score = { us: 0, them: 0 };
  const progression: MatchState['progression'] = [];
  const penalties: MatchState['penalties'] = { for: 0, against: 0, byPeriod: {} };
  const penaltiesByOffence: Record<string, number> = {};
  const tallies: MatchState['tallies'] = {};
  const noBall = (): SetPieceTally => ({
    us: { won: 0, lost: 0 },
    them: { won: 0, lost: 0 },
    unknown: { won: 0, lost: 0 },
  });
  const setPiece: MatchState['setPiece'] = { lineout: noBall(), scrum: noBall() };
  /**
   * `from` and `until`: when the time off starts and ends, on `playMs`. `tookOff`: the card took a
   * player off the field, so its return puts them back (a carded replacement was never on it).
   */
  const cards = new Map<
    string,
    SinBin & { returned: boolean; from: number; until: number; tookOff: boolean }
  >();
  /** A card that only repeats one already in force → that card, so its return still counts. */
  const sameAs = new Map<string, string>();
  const playing = new Set(cfg.starters);
  const bench = new Set(cfg.bench);
  const onSince = new Map<string, number>();
  const played: Record<string, number> = {};
  for (const id of cfg.starters) onSince.set(id, 0);
  const subs = new Map<string, { offId: string; onId: string; type: string }>();
  /** Players sent off with a replaceable (20-minute) red card: id → card and `playMs`. */
  const sentOff = new Map<string, { cardId: string; at: number }>();
  let replacementsUsed = 0;

  // An entry's time can be corrected to one that hasn't been played yet: no minutes come from that.
  const goOff = (id: string, at: number) => {
    const since = onSince.get(id);
    if (since !== undefined)
      played[id] = (played[id] ?? 0) + Math.max(0, Math.min(at, playNow) - since);
    onSince.delete(id);
  };
  const goOn = (id: string, at: number) => {
    if (!onSince.has(id)) onSince.set(id, Math.min(at, playNow));
  };
  /** Can't come on: in the bin, or sent off (for good, even once a red's replacement is on). */
  const carded = (id: string) =>
    [...cards.values()].some(
      (c) =>
        c.team === 'us' && c.playerId === id && (c.colour === 'red' || (c.tookOff && !c.returned)),
    );

  for (const { e, period, at } of entries) {
    const p = e.payload;
    switch (p.kind) {
      case 'score': {
        score[p.team] += pointsFor(p.type, cfg.points);
        if (SCORING[p.type]) {
          const chartMs = period % 2 ? Math.min(e.gameMs, period * cfg.halfMs) : e.gameMs;
          progression.push({ gameMs: e.gameMs, chartMs, ...score, eventId: e.id });
        }
        break;
      }
      case 'penalty': {
        penalties[p.side] += 1;
        const bp = (penalties.byPeriod[period] ??= { for: 0, against: 0 });
        bp[p.side] += 1;
        if (p.side === 'against') {
          const key = p.offence ?? 'other';
          penaltiesByOffence[key] = (penaltiesByOffence[key] ?? 0) + 1;
        }
        break;
      }
      case 'tally':
        tallies[p.tally] = (tallies[p.tally] ?? 0) + 1;
        for (const sp of SET_PIECES) {
          if (p.tally === `${sp}_won`) setPiece[sp][p.ball ?? 'unknown'].won += 1;
          if (p.tally === `${sp}_lost`) setPiece[sp][p.ball ?? 'unknown'].lost += 1;
        }
        break;
      case 'card': {
        const permanent = p.colour === 'red' && (p.mode ?? cfg.redCardMode) === 'permanent';
        const dur = p.colour === 'yellow' ? cfg.sinBinMs : RED_REPLACE_MS;
        // A named player is only ever one player off, whatever is recorded on top.
        const named = p.team === 'us' ? p.playerId : null;
        const open = named
          ? [...cards.values()].find((c) => !c.returned && c.team === 'us' && c.playerId === named)
          : undefined;
        let from = at;
        if (open) {
          const running = open.permanent || at < open.until;
          // Already sent off, or the same yellow from a second device.
          if (open.colour === 'red' || (p.colour === 'yellow' && running)) {
            sameAs.set(e.id, open.cardId);
            break;
          }
          open.returned = true;
          // A yellow upgraded to red: the player has been off since the yellow.
          if (running) from = open.from;
        }
        const until = permanent ? Infinity : from + dur;
        cards.set(e.id, {
          cardId: e.id,
          team: p.team,
          playerId: p.playerId ?? null,
          colour: p.colour,
          issuedGameMs: e.gameMs,
          remainingMs: Math.max(0, until - playNow),
          permanent,
          returned: false,
          from,
          until,
          tookOff: !!named && (playing.has(named) || !!open?.tookOff),
        });
        if (p.team === 'us' && p.playerId && playing.has(p.playerId)) {
          goOff(p.playerId, at);
          playing.delete(p.playerId);
          if (p.colour === 'red' && !permanent) sentOff.set(p.playerId, { cardId: e.id, at });
        } else if (named && open && p.colour === 'red' && !permanent)
          sentOff.set(named, { cardId: e.id, at: from });
        if (named && p.colour === 'red') bench.delete(named);
        break;
      }
      case 'card_return': {
        const c = cards.get(sameAs.get(p.cardId) ?? p.cardId);
        // Only a yellow is returned from. One upgraded since (by another device) stays off.
        if (c && c.colour === 'yellow' && !c.returned) {
          c.returned = true;
          if (c.tookOff && c.playerId) {
            playing.add(c.playerId);
            goOn(c.playerId, at);
          }
        }
        break;
      }
      case 'sub': {
        if (playing.has(p.onId) || carded(p.onId)) break;
        // 20-minute red card (law trial): once served, a replacement comes on for the sent-off player.
        const red = playing.has(p.offId) ? undefined : sentOff.get(p.offId);
        if (red) {
          if (at < red.at + RED_REPLACE_MS) break;
          const c = cards.get(red.cardId);
          if (c) c.returned = true;
          sentOff.delete(p.offId);
        } else if (!playing.has(p.offId)) break;
        else {
          playing.delete(p.offId);
          goOff(p.offId, at);
        }
        bench.delete(p.onId);
        if (!red) bench.add(p.offId);
        playing.add(p.onId);
        goOn(p.onId, at);
        subs.set(e.id, { offId: p.offId, onId: p.onId, type: p.type });
        if (p.type === 'tactical') replacementsUsed += 1;
        break;
      }
      case 'sub_return': {
        const s = subs.get(p.subId);
        if (!s || s.type !== 'temporary' || !playing.has(s.onId)) break;
        // Already back some other way, or since sent to the bin.
        if (playing.has(s.offId) || carded(s.offId)) break;
        playing.delete(s.onId);
        goOff(s.onId, at);
        bench.add(s.onId);
        bench.delete(s.offId);
        playing.add(s.offId);
        goOn(s.offId, at);
        subs.delete(p.subId);
        break;
      }
      default:
        break;
    }
  }

  // Close on-field intervals now, or at the end of the last period.
  for (const [id, since] of onSince) played[id] = (played[id] ?? 0) + Math.max(0, playNow - since);

  const sinBins = [...cards.values()].filter(
    (c) => !c.returned && (c.permanent || c.colour === 'yellow' || c.remainingMs > 0),
  );
  const down = (team: 'us' | 'them') => sinBins.filter((c) => c.team === team).length;
  return {
    clock,
    score,
    progression,
    onField: { us: starters - down('us'), them: starters - down('them') },
    sinBins: sinBins.map(({ returned: _r, from: _f, until: _u, tookOff: _t, ...c }) => c),
    penalties,
    penaltiesByOffence,
    tallies,
    setPiece,
    minutesPlayed: played,
    playing: [...playing],
    bench: [...bench],
    replacementsUsed,
    log: entries.map((x) => x.e),
    periodOf: Object.fromEntries(entries.map((x) => [x.e.id, x.period])),
  };
}

export function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
