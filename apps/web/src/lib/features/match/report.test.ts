import { describe, expect, it } from 'vitest';
import {
  clockAt,
  matchConfig,
  reduceMatch,
  type MatchEvent,
  type MatchPayload,
} from '@phaseplay/shared';
import type { TeamSnapshot } from '#lib/data/types';
import {
  logCsv,
  logRows,
  isFinal,
  matchStatus,
  missingNote,
  penaltyMarks,
  reportSections,
  tallyRows,
  type ReportSource,
} from './report';
import { spread } from './zones';

const MIN = 60e3;
const T0 = Date.UTC(2026, 2, 14, 15, 0);
let n = 0;
const ev = (min: number, payload: MatchPayload, wall = min): MatchEvent => ({
  id: `e${++n}`,
  seq: n,
  payload,
  gameMs: min * MIN,
  wallAt: T0 + wall * MIN,
});
const snap = {
  rows: { members: { p1: { id: 'p1', displayName: '=Danger "Mouse"' } } },
} as unknown as TeamSnapshot;
const cfg = matchConfig('15s', null, { starters: ['p1'], bench: [] });

function source(events: MatchEvent[]): ReportSource {
  return {
    state: reduceMatch(events, cfg, T0 + 200 * MIN),
    cfg,
    offset: 0,
    snap,
    lineup: null,
    us: 'PRFC',
    opponent: 'Harlow',
    tournament: false,
    tz: 'UTC',
    date: '2026-03-14',
    unfinished: false,
  };
}
const zone = { x: 0.89, y: 0.5 };
const full = () => [
  ev(0, { kind: 'period_start', period: 1 }),
  ev(6, { kind: 'score', team: 'us', type: 'try', playerId: 'p1' }),
  ev(14, { kind: 'penalty', side: 'against', offence: 'ruck', zone, outcome: 'drop_22' }),
  ev(15, { kind: 'penalty', side: 'for' }),
  ev(20, { kind: 'penalty', side: 'for', zone, outcome: 'goal_line_drop' }),
  ev(41, { kind: 'tally', tally: 'lineout_won', ball: 'them' }),
  ev(42, { kind: 'period_end', period: 1 }),
  ev(40, { kind: 'period_start', period: 2 }, 57),
  ev(41, { kind: 'score', team: 'them', type: 'penalty_goal' }, 58),
  ev(80, { kind: 'period_end', period: 2 }, 97),
];

describe('tally rows', () => {
  it('split set piece by whose ball, and hide what is no longer asked unless it was recorded', () => {
    const now = reduceMatch(
      [
        ev(0, { kind: 'period_start', period: 1 }),
        ev(1, { kind: 'tally', tally: 'lineout_won', ball: 'us' }),
        ev(2, { kind: 'tally', tally: 'lineout_lost', ball: 'them' }),
        ev(3, { kind: 'tally', tally: 'scrum_lost', ball: 'us' }),
      ],
      cfg,
      T0 + 5 * MIN,
    );
    const rows = tallyRows(now);
    expect(rows.map((r) => r.label)).toEqual([
      'Lineouts, our throw',
      'Lineouts, their throw',
      'Scrums, our put-in',
      'Scrums, their put-in',
      'Turnovers',
      'Tackles',
    ]);
    expect(rows[0]).toMatchObject({ won: 1, lost: 0 });
    expect(rows[1]).toMatchObject({ won: 0, lost: 1 });
    expect(rows[2]).toMatchObject({ won: 0, lost: 1 });

    const older = reduceMatch(
      [
        ev(0, { kind: 'period_start', period: 1 }),
        ev(1, { kind: 'tally', tally: 'lineout_won' }),
        ev(2, { kind: 'tally', tally: 'restart_lost' }),
      ],
      cfg,
      T0 + 5 * MIN,
    );
    const labels = tallyRows(older).filter((r) => r.won + r.lost);
    expect(labels).toEqual([
      { label: 'Lineouts, throw not noted', won: 1, lost: 0 },
      { label: 'Restarts', won: 0, lost: 1 },
    ]);
  });
});

describe('the match log with times', () => {
  it('says which half, the game clock, the time of day and the running score', () => {
    const rows = logRows(source(full()));
    expect(rows).toHaveLength(10);
    expect(rows[1]).toMatchObject({ half: '1st half', clock: '06:00', score: '5–0' });
    expect(rows[1]!.time).toMatch(/3:06/);
    expect(rows[2]!.detail).toBe('Ruck / breakdown · Their 22, middle · 22 drop-out');
    expect(rows[5]).toMatchObject({ half: '1st half', clock: '41:00', detail: 'Their throw' });
    // The same clock reading, after the break.
    expect(rows[8]).toMatchObject({ half: '2nd half', clock: '41:00', score: '5–3' });
  });

  it('leaves out the time of day once an entry’s time was corrected', () => {
    const events = full();
    events.push(ev(30, { kind: 'edit', supersedesId: events[3]!.id, gameMs: 30 * MIN }, 99));
    const row = logRows(source(events)).find((r) => r.e.id === events[3]!.id)!;
    expect(row).toMatchObject({ clock: '30:00', time: '' });
  });

  it('puts an entry corrected to just before half time in the first half, as the totals do', () => {
    const events = [
      ev(0, { kind: 'period_start', period: 1 }),
      ev(38.5, { kind: 'period_end', period: 1 }),
      ev(40, { kind: 'period_start', period: 2 }, 50),
      ev(45, { kind: 'penalty', side: 'for' }, 55),
    ];
    // Said as 39:00, a little after the whistle: still the first half.
    events.push(ev(39, { kind: 'edit', supersedesId: events[3]!.id, gameMs: 39 * MIN }, 56));
    const src = source(events);
    const rows = logRows(src);
    expect(rows.map((r) => r.what)).toEqual([
      'Kick-off',
      'Penalty to us',
      'Half time',
      '2nd half under way',
    ]);
    expect(rows[1]).toMatchObject({ half: '1st half', clock: '39:00' });
    expect(src.state.penalties.byPeriod).toEqual({ 1: { for: 1, against: 0 } });
  });

  it('is a spreadsheet that quotes text and never runs a name as a formula', () => {
    const csv = logCsv(source(full()));
    expect(
      csv.startsWith(
        '\uFEFFDate,Match,Half,Game clock,Time of day,What,Details,Score\r\n2026-03-14,PRFC v Harlow,1st half,00:00,',
      ),
    ).toBe(true);
    expect(csv.trimEnd().split('\r\n')).toHaveLength(11);
    expect(csv).toContain(`"'=Danger ""Mouse"""`);
  });
});

describe('penalty positions', () => {
  it('keep the number they have in the table, and never sit on top of each other', () => {
    const src = source(full());
    const marks = penaltyMarks(src);
    expect(marks.map((m) => m.n)).toEqual([1, 3]);
    expect(marks[0]!.x).not.toBe(marks[1]!.x);
    const table = reportSections(src).find((s) => s.title === 'Penalties')!;
    expect(table.kind === 'table' && table.rows[2]).toEqual([
      '3',
      '1st half',
      '20:00',
      'PRFC',
      '',
      '',
      'Their 22, middle',
      'Goal-line drop-out',
    ]);
  });

  it('stay inside their zone however many there are', () => {
    for (const count of [1, 2, 5, 12, 30]) {
      const out = spread(Array.from({ length: count }, () => ({ x: 0.89, y: 5 / 6 })));
      expect(new Set(out.map((d) => `${d.x},${d.y}`)).size).toBe(count);
      for (const d of out) {
        expect(d.x).toBeGreaterThan(0.78);
        expect(d.x).toBeLessThan(1);
        expect(d.y).toBeGreaterThan(2 / 3);
        expect(d.y).toBeLessThan(1);
      }
    }
  });
});

it('every row of the full report has a cell for each column', () => {
  for (const s of reportSections(source(full())))
    if (s.kind === 'table') {
      expect(s.cols).toHaveLength(s.head.length);
      for (const r of s.rows) expect(r).toHaveLength(s.head.length);
    }
});

it('a corrected stoppage has the same time in the table and in the log', () => {
  const off = ev(10, { kind: 'time_off', reason: 'referee' });
  const events = [
    ev(0, { kind: 'period_start', period: 1 }),
    off,
    ev(10, { kind: 'time_on' }, 12),
    ev(8, { kind: 'edit', supersedesId: off.id, gameMs: 8 * MIN }, 13),
  ];
  const src = source(events);
  const table = reportSections(src).find((s) => s.title === 'Stoppages');
  expect(table?.kind === 'table' && table.rows[0]!.slice(1, 2)).toEqual(['08:00']);
  expect(logRows(src).find((r) => r.e.id === off.id)?.clock).toBe('08:00');
});

it('a copy that may lack entries says so in the spreadsheet', () => {
  const missing = missingNote(false, true, 'Sat 14 Mar, 17:00');
  const last = (m?: string) =>
    logCsv({ ...source(full()), missing: m })
      .trimEnd()
      .split('\r\n')
      .at(-1);
  expect(last(missing)).toContain('without reaching the server');
  expect(last('')).not.toContain('Note');
  expect(missingNote(true, true, '')).toBe('');
  expect(missingNote(true, false, '')).toContain("couldn't be read");
});

it('only calls it full time once the last whistle is recorded', () => {
  const log = full();
  const status = (events: MatchEvent[], min: number, unfinished = false) => {
    const c = clockAt(events, cfg, T0 + min * MIN);
    return [matchStatus(c, 0, unfinished), isFinal(c)];
  };
  expect(status([], 0)).toEqual(['Not started', false]);
  expect(status(log.slice(0, 2), 12)).toEqual(['At 12:00', false]);
  expect(status(log.slice(0, 7), 50)).toEqual(['Half time', false]);
  expect(status(log.slice(0, 9), 900, true)).toEqual(['Full time not recorded', false]);
  expect(status(log, 900)).toEqual(['Full time', true]);
});
