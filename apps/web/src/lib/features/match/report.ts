/**
 * The full match report (PLAN.md M6 §Afterwards) as plain data: tables for the summary, the PDF and
 * the spreadsheet of times, all from one reduced match so they can't disagree. Pure; no DOM.
 */
import {
  OFFENCE_LABELS,
  OUTCOME_LABELS,
  SCORE_LABELS,
  STOPPAGE_LABELS,
  formatClock,
  pointsFor,
  type ClockState,
  type MatchConfig,
  type MatchEvent,
  type MatchState,
} from '@phaseplay/shared';
import type { DocSection } from '@phaseplay/diagram/export/match-document';
import { memberName } from '#lib/data/selectors';
import { time } from '#lib/format';
import type { TeamSnapshot } from '#lib/data/types';
import { describe, periodLabel, type Lineup } from './lineup';
import { spread, zoneName } from './zones';

export type ReportSource = {
  state: MatchState;
  cfg: MatchConfig;
  /** Game-clock offset of this game (tournaments), taken off every time shown. */
  offset: number;
  snap: TeamSnapshot | null;
  lineup: Lineup | null;
  us: string;
  opponent: string;
  tournament: boolean;
  tz: string;
  /** The day it was played (YYYY-MM-DD), and which game of a tournament. */
  date: string;
  game?: number | null;
  /** The last whistle was never tapped, so times stop at the last entry. */
  unfinished: boolean;
  /** Why some of the match may be missing from this copy, if it may be. */
  missing?: string;
};

/** What a report made without the server's log, or without this device's, has to own up to. */
export function missingNote(upToDate: boolean, localRead: boolean | null, at: string): string {
  return [
    upToDate
      ? ''
      : `Made ${at} without reaching the server, so entries from other phones may be missing.`,
    localRead === false
      ? "This device's own log couldn't be read, so its unsent entries may be missing."
      : '',
  ]
    .filter(Boolean)
    .join(' ');
}

/** Won / lost rows. Lineouts and scrums are split by whose ball; old restarts show only if counted. */
export function tallyRows(s: MatchState): { label: string; won: number; lost: number }[] {
  const pair = (label: string, won: number | undefined, lost: number | undefined) => ({
    label,
    won: won ?? 0,
    lost: lost ?? 0,
  });
  const { lineout, scrum } = s.setPiece;
  const t = s.tallies;
  const some = (r: { won: number; lost: number }) => r.won + r.lost > 0;
  return [
    pair('Lineouts, our throw', lineout.us.won, lineout.us.lost),
    pair('Lineouts, their throw', lineout.them.won, lineout.them.lost),
    ...[pair('Lineouts, throw not noted', lineout.unknown.won, lineout.unknown.lost)].filter(some),
    pair('Scrums, our put-in', scrum.us.won, scrum.us.lost),
    pair('Scrums, their put-in', scrum.them.won, scrum.them.lost),
    ...[pair('Scrums, put-in not noted', scrum.unknown.won, scrum.unknown.lost)].filter(some),
    pair('Turnovers', t.turnover_won, t.turnover_lost),
    ...[pair('Restarts', t.restart_won, t.restart_lost)].filter(some),
    pair('Tackles', t.tackle, t.missed_tackle),
  ];
}

/** Nobody kept tallies: say that, rather than report a match with no lineouts in it. */
export const tallied = (rows: { won: number; lost: number }[]) =>
  rows.some((r) => r.won + r.lost > 0);

export const rate = (won: number, lost: number) =>
  won + lost ? `${Math.round((won / (won + lost)) * 100)}%` : '–';

/** Where the match had got to, in words. Never "Full time" unless the last whistle was recorded. */
export function matchStatus(clock: ClockState, offset: number, unfinished: boolean): string {
  if (!clock.period) return 'Not started';
  if (unfinished) return 'Full time not recorded';
  if (clock.inPeriod) return `At ${formatClock(clock.gameMs - offset)}`;
  return clock.period % 2 ? 'Half time' : 'Full time';
}
export const isFinal = (clock: ClockState) =>
  clock.period > 0 && !clock.inPeriod && clock.period % 2 === 0;

export type LogRow = {
  e: MatchEvent;
  half: string;
  clock: string;
  /** Time of day it was tapped; empty once the time was corrected, as the tap says nothing then. */
  time: string;
  what: string;
  detail: string;
  /** Running score, on scoring entries. */
  score: string;
};

/** Every entry, first to last, with the half and both times. */
export function logRows(src: ReportSource): LogRow[] {
  const { state: s, offset, snap, opponent, tournament, tz } = src;
  const scoreAt = new Map(s.progression.map((p) => [p.eventId, `${p.us}–${p.them}`]));
  return s.log.map((e) => {
    const d = describe(e, { snap, opponent, tournament, log: s.log });
    return {
      e,
      half: periodLabel(s.periodOf[e.id] ?? 0, false),
      clock: formatClock(e.gameMs - offset),
      time: e.timeCorrected ? '' : time(e.wallAt, tz),
      what: d.title,
      detail: d.detail ?? '',
      score: scoreAt.get(e.id) ?? '',
    };
  });
}

/** Penalties that had a position, as marks on the pitch. `n` is the penalty's number in the match. */
export function penaltyMarks(src: Pick<ReportSource, 'state' | 'offset'>) {
  const pens = src.state.log.flatMap((e) =>
    e.payload.kind === 'penalty' ? [{ e, p: e.payload }] : [],
  );
  return spread(
    pens.flatMap(({ e, p }, i) =>
      p.zone
        ? [
            {
              ...p.zone,
              n: i + 1,
              kind: p.side,
              label: `${formatClock(e.gameMs - src.offset)} penalty ${p.side === 'for' ? 'to us' : 'against us'}${p.offence ? `, ${OFFENCE_LABELS[p.offence]}` : ''}: ${zoneName(p.zone)}`,
            },
          ]
        : [],
    ),
  );
}

/** Everything in the summary plus the whole log, as sections for the PDF. */
export function reportSections(src: ReportSource): DocSection[] {
  const { state: s, cfg, offset, snap, lineup, us, opponent } = src;
  const log = logRows(src);
  const name = (id: string | null | undefined) => (id ? memberName(snap, id) : '');
  const side = (t: 'us' | 'them') => (t === 'us' ? us : opponent);
  const when = [{ w: 1.1 }, { w: 0.9 }];

  const scoring = log.flatMap((r) =>
    r.e.payload.kind === 'score'
      ? [
          [
            r.half,
            r.clock,
            side(r.e.payload.team),
            SCORE_LABELS[r.e.payload.type],
            name(r.e.payload.playerId),
            pointsFor(r.e.payload.type, cfg.points) ? r.score : '',
          ],
        ]
      : [],
  );
  const cards = log.flatMap((r) =>
    r.e.payload.kind === 'card'
      ? [
          [
            r.half,
            r.clock,
            side(r.e.payload.team),
            r.e.payload.colour === 'yellow' ? 'Yellow' : 'Red',
            name(r.e.payload.playerId),
          ],
        ]
      : [],
  );
  const penalties = log
    .flatMap((r) => (r.e.payload.kind === 'penalty' ? [{ r, p: r.e.payload }] : []))
    .map(({ r, p }, i) => [
      String(i + 1),
      r.half,
      r.clock,
      p.side === 'for' ? us : opponent,
      p.offence ? OFFENCE_LABELS[p.offence] : '',
      name(p.playerId),
      p.zone ? zoneName(p.zone) : '',
      p.outcome ? OUTCOME_LABELS[p.outcome] : '',
    ]);
  const marks = penaltyMarks(src);

  const tackles = new Map<string, { made: number; missed: number }>();
  for (const { e } of log) {
    const p = e.payload;
    if (p.kind !== 'tally' || !p.playerId) continue;
    if (p.tally !== 'tackle' && p.tally !== 'missed_tackle') continue;
    const t = tackles.get(p.playerId) ?? { made: 0, missed: 0 };
    if (p.tally === 'tackle') t.made += 1;
    else t.missed += 1;
    tackles.set(p.playerId, t);
  }

  const minutes = [
    ...new Set([
      ...(lineup?.starters ?? []),
      ...(lineup?.bench ?? []),
      ...Object.keys(s.minutesPlayed),
    ]),
  ].map((id) => [
    String(lineup?.shirt.get(id) ?? ''),
    name(id),
    `${Math.round((s.minutesPlayed[id] ?? 0) / 60e3)}'`,
  ]);
  const half = Math.ceil(minutes.length / 2);
  const halves = Object.entries(s.penalties.byPeriod).map(
    ([p, c]) => `${periodLabel(Number(p), false)}: ${c.for} for, ${c.against} against`,
  );

  return [
    {
      kind: 'table',
      title: 'Scoring',
      head: ['Half', 'Clock', 'Team', 'Score', 'Player', 'Total'],
      cols: [...when, { w: 1.8 }, { w: 1.8 }, { w: 2.2 }, { w: 0.9, align: 'right' }],
      rows: scoring,
      empty: 'No scores.',
    },
    {
      kind: 'table',
      title: 'Cards',
      head: ['Half', 'Clock', 'Team', 'Card', 'Player'],
      cols: [...when, { w: 2.2 }, { w: 1.2 }, { w: 3.3 }],
      rows: cards,
      empty: 'No cards.',
    },
    {
      kind: 'table',
      title: 'Penalties',
      note: [`${s.penalties.for} for, ${s.penalties.against} against`, ...halves].join('  ·  '),
      head: ['#', 'Half', 'Clock', 'To', 'Offence', 'Our player', 'Position', 'Outcome'],
      cols: [
        { w: 0.4 },
        { w: 0.9 },
        { w: 0.8 },
        { w: 1.4 },
        { w: 1.5 },
        { w: 1.6 },
        { w: 1.6 },
        { w: 1.6 },
      ],
      rows: penalties,
      empty: 'No penalties.',
    },
    ...(marks.length
      ? [
          {
            kind: 'pitch' as const,
            title: 'Where the penalties were',
            note: 'Numbers match the table above.',
            forLabel: `To ${us}`,
            againstLabel: `To ${opponent}`,
            marks,
          },
        ]
      : []),
    {
      kind: 'table',
      title: 'Set piece and tallies',
      note: `Won and lost by ${us}`,
      head: ['Tally', 'Won', 'Lost', 'Rate'],
      cols: [
        { w: 4 },
        { w: 1, align: 'right' },
        { w: 1, align: 'right' },
        { w: 1, align: 'right' },
      ],
      rows: tallied(tallyRows(s))
        ? tallyRows(s).map((r) => [r.label, String(r.won), String(r.lost), rate(r.won, r.lost)])
        : [],
      empty: 'None were kept for this match.',
    },
    ...(tackles.size
      ? [
          {
            kind: 'table' as const,
            title: 'Tackles by player',
            head: ['Player', 'Made', 'Missed'],
            cols: [{ w: 5 }, { w: 1, align: 'right' as const }, { w: 1, align: 'right' as const }],
            rows: [...tackles.entries()]
              .sort((a, b) => b[1].made - a[1].made)
              .map(([id, t]) => [name(id), String(t.made), String(t.missed)]),
          },
        ]
      : []),
    {
      kind: 'table',
      title: 'Minutes played',
      note: [
        lineup?.pickedFor
          ? `The team sheet was picked for ${lineup.pickedFor}, so minutes may be off.`
          : '',
        src.unfinished ? 'Full time was not recorded, so minutes stop at the last entry.' : '',
      ]
        .filter(Boolean)
        .join(' '),
      head: ['', 'Player', 'Min', '', 'Player', 'Min'],
      cols: [
        { w: 0.5, align: 'right' },
        { w: 3 },
        { w: 0.8, align: 'right' },
        { w: 0.7, align: 'right' },
        { w: 3 },
        { w: 0.8, align: 'right' },
      ],
      rows: minutes.slice(0, half).map((m, i) => [...m, ...(minutes[half + i] ?? ['', '', ''])]),
      empty: "No team sheet, so minutes can't be counted.",
    },
    {
      kind: 'table',
      title: 'Stoppages',
      head: ['Half', 'Clock', 'Reason', 'Length'],
      cols: [...when, { w: 4.5 }, { w: 1.2, align: 'right' }],
      rows: s.clock.stoppages.map((st) => [
        periodLabel(st.period, false),
        formatClock(st.gameMs - offset),
        STOPPAGE_LABELS[st.reason as keyof typeof STOPPAGE_LABELS] ?? st.reason,
        st.endWall ? formatClock(st.endWall - st.startWall) : 'ongoing',
      ]),
      empty: 'No time off.',
    },
    {
      kind: 'table',
      title: 'Match log',
      note: 'Entries as corrected, with the time of day each was tapped. That is left blank where the game clock was corrected.',
      head: ['Half', 'Clock', 'Time', 'What', 'Details', 'Score'],
      cols: [{ w: 1 }, { w: 0.8 }, { w: 1 }, { w: 2.6 }, { w: 3.6 }, { w: 0.8, align: 'right' }],
      rows: log.map((r) => [r.half, r.clock, r.time, r.what, r.detail, r.score]),
    },
  ];
}

/** One CSV cell. A leading = + - @ would run as a formula in a spreadsheet, so it's defused. */
const cell = (v: string) => {
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};

/** The match log as a spreadsheet (with a byte-order mark, so Excel reads accents). Every row says
 *  which match it's from, so logs can be put together. If some may be missing, the last row says so. */
export function logCsv(src: ReportSource): string {
  const match = `${src.us} v ${src.opponent}${src.game ? `, game ${src.game}` : ''}`;
  const note = src.missing ? [[src.date, match, '', '', '', 'Note', src.missing, '']] : [];
  const rows = logRows(src).map((r) => [
    src.date,
    match,
    r.half,
    r.clock,
    r.time,
    r.what,
    r.detail,
    r.score,
  ]);
  const head = ['Date', 'Match', 'Half', 'Game clock', 'Time of day', 'What', 'Details', 'Score'];
  return (
    '\uFEFF' + [head, ...rows, ...note].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n'
  );
}
