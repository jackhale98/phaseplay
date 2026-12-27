/**
 * Whole-match helpers shared by match mode (summary, tournament day) and season stats, so both
 * count minutes and scores the same way.
 *
 * 7s tournament day (PLAN.md M6 §Afterwards). A tournament event keeps ONE append-only match log,
 * and each game on the day is a pair of consecutive periods: periods 1–2 are game 1, periods 3–4
 * are game 2 (the shared reducer and the API accept periods 1–12, so one tournament event holds up
 * to six recorded games). Every event belongs to the game whose kick-off (`period_start` of an odd
 * period) most recently preceded it on the wall clock; corrections follow their target. Each game
 * is then reduced on its own (so the lineup resets to the team sheet at every kick-off), and
 * minutes played are summed across games. Nothing is stored outside the synced log, so every
 * device agrees.
 */
import {
  MAX_PERIODS,
  clockAt,
  effectiveLog,
  reduceMatch,
  type MatchConfig,
  type MatchEvent,
  type MatchState,
} from './match';
import { RULES, type Format } from './rugby';
import { convertSlots, type SheetSlots } from './sheets';
import type { PublishedSheet, TeamEvent, TeamSheet } from './api';

export const MAX_GAMES = MAX_PERIODS / 2;

/** Wall times of each game's kick-off, in order (only kick-offs still in effect). */
export function kickoffs(events: MatchEvent[]): number[] {
  return effectiveLog(events)
    .filter((e) => e.payload.kind === 'period_start' && e.payload.period % 2 === 1)
    .map((e) => e.wallAt)
    .sort((a, b) => a - b);
}

export const gameOfPeriod = (period: number) => Math.max(1, Math.ceil(period / 2));
/** First period of a game. */
export const firstPeriod = (game: number) => game * 2 - 1;

/** Split the raw log into games (1-based array index + 1). Always at least one game. */
export function splitGames(events: MatchEvent[]): MatchEvent[][] {
  const starts = kickoffs(events);
  const gameAt = (wallAt: number) => {
    let g = 1;
    for (let i = 0; i < starts.length; i++) if (starts[i]! <= wallAt) g = i + 1;
    return g;
  };
  const byId = new Map(events.map((e) => [e.id, e]));
  const rootOf = (e: MatchEvent): MatchEvent => {
    let cur = e;
    for (let i = 0; i < 20; i++) {
      const p = cur.payload;
      if (p.kind !== 'edit' && p.kind !== 'void') return cur;
      const t = byId.get(p.supersedesId);
      if (!t) return cur;
      cur = t;
    }
    return cur;
  };
  const games: MatchEvent[][] = Array.from({ length: Math.max(1, starts.length) }, () => []);
  for (const e of events) games[Math.min(games.length, gameAt(rootOf(e).wallAt)) - 1]!.push(e);
  return games;
}

/** Offset to show a game's clock from 00:00 (game 2 starts at 2 × half on the shared clock). */
export const gameOffsetMs = (game: number, halfMs: number) => (game - 1) * 2 * halfMs;

export type DayGame = { game: number; state: MatchState; events: MatchEvent[] };

/** This far past a half's length nobody is still playing: the whistle was never tapped. */
const overrunMs = (halfMs: number) => Math.max(15 * 60e3, halfMs * 0.75);
const QUIET_MS = 2 * 3600e3;

/** Can the period in progress at `at` no longer be going on, `last` being the last thing recorded? */
function ranOver(log: MatchEvent[], cfg: Pick<MatchConfig, 'halfMs'>, at: number, last: number) {
  const c = clockAt(log, cfg, at);
  const into = c.gameMs - Math.max(0, c.period - 1) * cfg.halfMs;
  return c.inPeriod && (into > cfg.halfMs + overrunMs(cfg.halfMs) || at - last > QUIET_MS);
}

/**
 * When the last thing in a match was recorded. Corrections don't count, nor does an entry added
 * once it can't still have been going on: putting a scorer right the next day must not give
 * everyone another day's minutes. A whistle always counts, however late.
 */
export function lastPlayed(events: MatchEvent[], cfg: Pick<MatchConfig, 'halfMs'>): number {
  const log = effectiveLog(events);
  const clock = log.filter((e) => /^(period|time)_/.test(e.payload.kind));
  let last = 0;
  for (const e of log) {
    const k = e.payload.kind;
    const whistle =
      k === 'period_start' || (k === 'period_end' && !clockAt(clock, cfg, e.wallAt).inPeriod);
    if (whistle || !last || !ranOver(clock, cfg, e.wallAt, last)) last = e.wallAt;
  }
  return last;
}

/**
 * When to reduce a match at for reading (the summary, reports). Normally `now`, but a match whose
 * last whistle was never tapped would keep its clock and everyone's minutes running for days: once
 * it can't still be going on, it's read as at its last entry, and `unfinished` says so. The same
 * goes for one left at half time.
 */
export function readAt(
  events: MatchEvent[],
  cfg: Pick<MatchConfig, 'halfMs'>,
  now: number,
): { at: number; unfinished: boolean } {
  const last = lastPlayed(events, cfg);
  const log = effectiveLog(events);
  const c = clockAt(log, cfg, now);
  const leftAtBreak = !c.inPeriod && c.period % 2 === 1 && now - last > QUIET_MS;
  return (leftAtBreak || ranOver(log, cfg, now, last)) && last <= now
    ? { at: last, unfinished: true }
    : { at: now, unfinished: false };
}

/**
 * Reduce each game of the day. With `settle`, a game is reduced at its own last entry rather than
 * `now`, so one left without a full-time whistle stops counting there (season stats); live views
 * leave it off so the game in progress keeps its running clock. Earlier games always settle.
 */
export function reduceDay(
  events: MatchEvent[],
  cfg: MatchConfig,
  now: number,
  opts: { settle?: boolean } = {},
): DayGame[] {
  return splitGames(events).map((evs, i, games) => {
    const over = opts.settle || i < games.length - 1;
    const at = over && evs.length ? Math.min(now, lastPlayed(evs, cfg)) : now;
    return { game: i + 1, events: evs, state: reduceMatch(evs, cfg, at) };
  });
}

/** member id → { per game ms, total ms } across the day. */
export function dayMinutes(games: DayGame[]): Map<string, { perGame: number[]; total: number }> {
  const out = new Map<string, { perGame: number[]; total: number }>();
  games.forEach((g, i) => {
    for (const [id, ms] of Object.entries(g.state.minutesPlayed)) {
      const row = out.get(id) ?? { perGame: games.map(() => 0), total: 0 };
      row.perGame[i] = (row.perGame[i] ?? 0) + ms;
      row.total += ms;
      out.set(id, row);
    }
  });
  return out;
}

export type SheetLineup = {
  format: Format;
  starters: string[];
  bench: string[];
  /** member id → shirt number (sheet slot). */
  shirt: Map<string, number>;
  hasSheet: boolean;
  /** Set when the sheet was picked for the other format and carried over (`convertSlots`). */
  pickedFor?: Format;
};

/** A team sheet's lineup: slots 1..starters start, the rest are the bench. */
export function sheetLineup(format: Format, slots: SheetSlots | null | undefined): SheetLineup {
  const n = RULES[format].starters;
  const filled = Object.entries(slots ?? {})
    .map(([k, id]) => [Number(k), id] as const)
    .filter((x): x is readonly [number, string] => !!x[1])
    .sort((a, b) => a[0] - b[0]);
  const shirt = new Map<string, number>();
  const starters: string[] = [];
  const bench: string[] = [];
  for (const [slot, id] of filled) {
    if (shirt.has(id)) continue;
    shirt.set(id, slot);
    (slot <= n ? starters : bench).push(id);
  }
  return { format, starters, bench, shirt, hasSheet: filled.length > 0 };
}

/**
 * The format a game is played in: the event's own, which a coach can change after picking the
 * team. An event that names none goes by its sheet, then the team's usual format.
 */
export const gameFormat = (
  event: Pick<TeamEvent, 'format'>,
  sheet: { format?: Format | null } | null | undefined,
  teamDefault: Format,
): Format => event.format ?? sheet?.format ?? teamDefault;

/**
 * The line-up a game is played and counted with, the same on every device: the last published
 * sheet when there is one (players only ever have that copy), otherwise the sheet as it stands
 * (a coach recording with a sheet they never published). Later draft edits don't rewrite history.
 */
export function matchLineup(
  sheet:
    | (Pick<TeamSheet, 'format' | 'slots' | 'status' | 'publishedAt'> & {
        published?: Pick<PublishedSheet, 'format' | 'slots'> | null;
      })
    | null
    | undefined,
  event: Pick<TeamEvent, 'format'>,
  teamDefault: Format,
): SheetLineup {
  const src = sheet?.published ?? sheet;
  const format = gameFormat(event, src, teamDefault);
  if (!src || (src.format ?? format) === format) return sheetLineup(format, src?.slots);
  return {
    ...sheetLineup(format, convertSlots(src.slots, src.format, format)),
    pickedFor: src.format,
  };
}
