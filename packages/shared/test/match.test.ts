import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  dayMinutes,
  effectiveLog,
  readAt,
  reduceDay,
  type MatchEvent,
  type MatchPayload,
  clockAt,
  matchConfig,
  pointsFor,
  reduceMatch,
  uuidv7,
  DEFAULT_POINTS,
  SCORE_TYPES,
} from '../src';

let seq = 0;
const ev = (wallAt: number, payload: MatchPayload, gameMs = 0, id = uuidv7()): MatchEvent => ({
  id,
  seq: seq++,
  wallAt,
  gameMs,
  payload,
});

const T0 = 1_700_000_000_000;
const cfg = matchConfig('15s', null);

describe('clockAt', () => {
  it('runs from period start and stops during time off', () => {
    const log = [
      ev(T0, { kind: 'period_start', period: 1 }),
      ev(T0 + 60_000, { kind: 'time_off', reason: 'injury' }),
      ev(T0 + 90_000, { kind: 'time_on' }),
    ];
    const c = clockAt(log, cfg, T0 + 120_000);
    expect(c.gameMs).toBe(90_000);
    expect(c.realElapsedMs).toBe(120_000);
    expect(c.stoppages).toHaveLength(1);
    expect(c.stoppages[0]!.endWall).toBe(T0 + 90_000);
  });

  it('starts the second half at the half length', () => {
    const log = [
      ev(T0, { kind: 'period_start', period: 1 }),
      ev(T0 + 41 * 60e3, { kind: 'period_end', period: 1 }),
      ev(T0 + 55 * 60e3, { kind: 'period_start', period: 2 }),
    ];
    expect(clockAt(log, cfg, T0 + 50 * 60e3).gameMs).toBe(41 * 60e3);
    expect(clockAt(log, cfg, T0 + 56 * 60e3).gameMs).toBe(41 * 60e3);
    expect(clockAt(log, cfg, T0 + 56 * 60e3).period).toBe(2);
  });

  it('has no drift: clock is a function of timestamps only', () => {
    const log = [ev(T0, { kind: 'period_start', period: 1 })];
    expect(clockAt(log, cfg, T0 + 40 * 60e3).gameMs).toBe(40 * 60e3);
  });
});

describe('reduceMatch', () => {
  it('sin bin pauses during time off and returns on prompt', () => {
    const card = ev(T0 + 5 * 60e3, { kind: 'card', team: 'them', colour: 'yellow' }, 5 * 60e3);
    const log = [
      ev(T0, { kind: 'period_start', period: 1 }),
      card,
      ev(T0 + 6 * 60e3, { kind: 'time_off', reason: 'referee' }, 6 * 60e3),
      ev(T0 + 16 * 60e3, { kind: 'time_on' }, 6 * 60e3),
    ];
    // 10 real minutes of time off do not count against the 10-minute sin bin.
    const s = reduceMatch(log, cfg, T0 + 17 * 60e3);
    expect(s.clock.gameMs).toBe(7 * 60e3);
    expect(s.sinBins[0]!.remainingMs).toBe(8 * 60e3);
    expect(s.onField).toEqual({ us: 15, them: 14 });
    const later = reduceMatch(log, cfg, T0 + 40 * 60e3);
    expect(later.sinBins[0]!.remainingMs).toBe(0);
    expect(later.onField.them).toBe(14);
    const back = reduceMatch(
      [...log, ev(T0 + 30 * 60e3, { kind: 'card_return', cardId: card.id }, 20 * 60e3)],
      cfg,
      T0 + 40 * 60e3,
    );
    expect(back.onField.them).toBe(15);
  });

  it('applies voids and edits', () => {
    const t = ev(T0 + 1000, { kind: 'score', team: 'us', type: 'try' }, 1000);
    const c = ev(T0 + 2000, { kind: 'score', team: 'us', type: 'conversion' }, 2000);
    const log = [
      ev(T0, { kind: 'period_start', period: 1 }),
      t,
      c,
      ev(T0 + 3000, { kind: 'edit', supersedesId: c.id, patch: { type: 'conversion_miss' } }),
    ];
    expect(reduceMatch(log, cfg, T0 + 5000).score).toEqual({ us: 5, them: 0 });
    const voided = [...log, ev(T0 + 4000, { kind: 'void', supersedesId: t.id })];
    expect(reduceMatch(voided, cfg, T0 + 5000).score).toEqual({ us: 0, them: 0 });
  });

  it('tracks subs and minutes played', () => {
    const a = uuidv7();
    const b = uuidv7();
    const c15 = matchConfig('15s', null, { starters: [a], bench: [b] });
    const log = [
      ev(T0, { kind: 'period_start', period: 1 }),
      ev(
        T0 + 20 * 60e3,
        { kind: 'sub', team: 'us', offId: a, onId: b, type: 'tactical' },
        20 * 60e3,
      ),
    ];
    const s = reduceMatch(log, c15, T0 + 30 * 60e3);
    expect(s.minutesPlayed[a]).toBe(20 * 60e3);
    expect(s.minutesPlayed[b]).toBe(10 * 60e3);
    expect(s.playing).toEqual([b]);
    expect(s.replacementsUsed).toBe(1);
  });

  it('a 20-minute red card can be replaced once served, restoring 15 players', () => {
    const a = uuidv7();
    const b = uuidv7();
    const c15 = matchConfig(
      '15s',
      { redCardMode: 'replace_after_20' },
      { starters: [a], bench: [b] },
    );
    const card = ev(
      T0 + 10 * 60e3,
      { kind: 'card', team: 'us', colour: 'red', playerId: a },
      10 * 60e3,
    );
    const early = ev(
      T0 + 20 * 60e3,
      { kind: 'sub', team: 'us', offId: a, onId: b, type: 'tactical' },
      20 * 60e3,
    );
    const onTime = ev(
      T0 + 31 * 60e3,
      { kind: 'sub', team: 'us', offId: a, onId: b, type: 'tactical' },
      31 * 60e3,
    );
    const base = [ev(T0, { kind: 'period_start', period: 1 }), card];
    expect(reduceMatch([...base, early], c15, T0 + 21 * 60e3).playing).toEqual([]);
    const s = reduceMatch([...base, onTime], c15, T0 + 35 * 60e3);
    expect(s.playing).toEqual([b]);
    expect(s.onField.us).toBe(15);
    expect(s.minutesPlayed[a]).toBe(10 * 60e3);
    expect(s.minutesPlayed[b]).toBe(4 * 60e3);
  });

  it('accepts a 6-game tournament day (12 periods)', () => {
    expect(() =>
      reduceMatch([ev(T0, { kind: 'period_start', period: 12 })], cfg, T0 + 1),
    ).not.toThrow();
  });

  it('property: score always equals the sum of effective scoring events', () => {
    const scoreArb = fc.record({
      team: fc.constantFrom('us' as const, 'them' as const),
      type: fc.constantFrom(...SCORE_TYPES),
      voided: fc.boolean(),
      at: fc.integer({ min: 0, max: 80 * 60e3 }),
    });
    fc.assert(
      fc.property(fc.array(scoreArb, { maxLength: 40 }), (scores) => {
        const log: MatchEvent[] = [ev(T0, { kind: 'period_start', period: 1 })];
        const expected = { us: 0, them: 0 };
        for (const s of scores) {
          const e = ev(T0 + s.at, { kind: 'score', team: s.team, type: s.type }, s.at);
          log.push(e);
          if (s.voided) log.push(ev(T0 + s.at + 1, { kind: 'void', supersedesId: e.id }));
          else expected[s.team] += pointsFor(s.type, DEFAULT_POINTS);
        }
        // Order of arrival must not matter (sync is a union by id).
        const shuffled = [...log].reverse();
        expect(reduceMatch(shuffled, cfg, T0 + 90 * 60e3).score).toEqual(expected);
      }),
    );
  });
});

/** Wall minute `w`, game-clock minute `g` (as match mode stores it). */
const at = (w: number, g: number, payload: MatchPayload) =>
  ev(T0 + Math.round(w * 60e3), payload, Math.round(g * 60e3));
const MIN = 60e3;

describe.each([
  { format: '15s' as const, half: 40, over: 4 },
  { format: '7s' as const, half: 7, over: 1.5 },
])('a first half that does not end on time ($format)', ({ format, half, over }) => {
  const [a, b, c] = [uuidv7(), uuidv7(), uuidv7()];
  const conf = matchConfig(format, { sinBinMinutes: 5 }, { starters: [a], bench: [b, c] });
  const end = half + over; // wall and game minute of the half-time whistle
  const second = end + 10; // wall minute the second half starts
  const halves = [
    at(0, 0, { kind: 'period_start', period: 1 }),
    at(end, end, { kind: 'period_end', period: 1 }),
    at(second, half, { kind: 'period_start', period: 2 }),
  ];
  const state = (log: MatchEvent[], wall: number) => reduceMatch(log, conf, T0 + wall * MIN);

  it('the clock still shows the second half from the half length', () => {
    expect(state(halves, second + 3).clock.gameMs).toBe((half + 3) * MIN);
  });

  it('a sin bin carries its time left over half time', () => {
    const card = at(end - 1, end - 1, { kind: 'card', team: 'them', colour: 'yellow' });
    const log = [...halves, card];
    const left = (wall: number) => state(log, wall).sinBins[0]!.remainingMs;
    expect(left(end - 0.5)).toBe(4.5 * MIN);
    expect(left(end + 5)).toBe(4 * MIN); // half time does not count
    expect(left(second)).toBe(4 * MIN);
    expect(left(second + 3)).toBe(1 * MIN);
    expect(left(second + 4)).toBe(0);
  });

  it('a half blown up early does not eat sin-bin time', () => {
    const early = [
      at(0, 0, { kind: 'period_start', period: 1 }),
      at(half - 2, half - 2, { kind: 'period_end', period: 1 }),
      at(half + 8, half, { kind: 'period_start', period: 2 }),
      at(half - 3, half - 3, { kind: 'card', team: 'them', colour: 'yellow' }),
    ];
    expect(state(early, half + 8).sinBins[0]!.remainingMs).toBe(4 * MIN);
    expect(state(early, half + 9).minutesPlayed[a!]).toBe((half - 1) * MIN);
  });

  it('subs apply in the order they happened, and minutes add up', () => {
    // b on in added time; b off for c early in the second half, at an earlier clock reading.
    const log = [
      ...halves,
      at(end - 0.5, end - 0.5, { kind: 'sub', team: 'us', offId: a!, onId: b!, type: 'tactical' }),
      at(second + 1, half + 1, { kind: 'sub', team: 'us', offId: b!, onId: c!, type: 'tactical' }),
    ];
    const s = state(log, second + 3);
    expect(s.playing).toEqual([c]);
    expect(s.replacementsUsed).toBe(2);
    expect(s.minutesPlayed).toEqual({
      [a!]: (end - 0.5) * MIN,
      [b!]: 1.5 * MIN,
      [c!]: 2 * MIN,
    });
  });

  it('penalties count in the half they were given', () => {
    const log = [
      ...halves,
      at(end - 0.5, end - 0.5, { kind: 'penalty', side: 'against' }),
      at(second + 0.5, half + 0.5, { kind: 'penalty', side: 'for' }),
    ];
    expect(state(log, second + 1).penalties.byPeriod).toEqual({
      1: { for: 0, against: 1 },
      2: { for: 1, against: 0 },
    });
  });

  it('the log and the score progression read in match order', () => {
    const late = at(end - 0.5, end - 0.5, { kind: 'score', team: 'us', type: 'try' });
    const next = at(second + 0.5, half + 0.5, { kind: 'score', team: 'them', type: 'try' });
    const s = state([next, late, ...halves], second + 1);
    expect(s.log.map((e) => e.id)).toEqual(
      [halves[0]!, late, halves[1]!, halves[2]!, next].map((e) => e.id),
    );
    expect(s.progression.map((p) => [p.us, p.them, p.chartMs / MIN])).toEqual([
      [5, 0, half], // added time is drawn at half time
      [5, 5, half + 0.5],
    ]);
  });

  it('an entry moved to before the half length goes back to the first half', () => {
    const pen = at(second + 1, half + 1, { kind: 'penalty', side: 'for' });
    const edit = (g: number) =>
      at(second + 2, g, { kind: 'edit', supersedesId: pen.id, gameMs: g * MIN });
    const per = (g: number) => state([...halves, pen, edit(g)], second + 3).penalties.byPeriod;
    expect(per(half - 1)).toEqual({ 1: { for: 1, against: 0 } });
    expect(per(half + 0.25)).toEqual({ 2: { for: 1, against: 0 } });
  });

  it('a missed half-time whistle counts as a half of normal length', () => {
    const log = [halves[0]!, halves[2]!];
    expect(state(log, second + 2).minutesPlayed[a!]).toBe((half + 2) * MIN);
  });

  it('two devices starting the same half count it once', () => {
    const again = at(second + 0.1, half, { kind: 'period_start', period: 2 });
    const between = at(second + 0.05, half + 0.05, { kind: 'penalty', side: 'for' });
    const s = state([...halves, again, between], second + 2);
    expect(s.minutesPlayed[a!]).toBe((end + 2) * MIN);
    expect(s.penalties.byPeriod).toEqual({ 2: { for: 1, against: 0 } });
    // Subs either side of the second tap still apply in the order they were made.
    const subs = [
      at(second + 0.08, half + 0.08, {
        kind: 'sub',
        team: 'us',
        offId: a!,
        onId: b!,
        type: 'tactical',
      }),
      at(second + 0.15, half + 0.05, {
        kind: 'sub',
        team: 'us',
        offId: b!,
        onId: c!,
        type: 'tactical',
      }),
    ];
    expect(state([...halves, again, ...subs], second + 2).playing).toEqual([c]);
  });

  it('a half-time whistle tapped late is put right by correcting its time', () => {
    const card = at(half - 1, half - 1, { kind: 'card', team: 'them', colour: 'yellow' });
    const off = at(half + 0.5, half + 0.5, { kind: 'time_off', reason: 'referee' });
    const on = at(half + 0.6, half + 0.5, { kind: 'time_on' });
    const fix = at(second + 1, half, {
      kind: 'edit',
      supersedesId: halves[1]!.id,
      gameMs: half * MIN,
    });
    const s = state([...halves, card, off, on, fix], second + 2);
    expect(s.sinBins[0]!.remainingMs).toBe(2 * MIN);
    expect(s.minutesPlayed[a!]).toBe((half + 2) * MIN);
    expect(s.clock.gameMs).toBe((half + 2) * MIN);
    // Everything recorded before the restart stays above it in the log.
    expect(s.log.at(-1)!.id).toBe(halves[2]!.id);
    expect(state([...halves, fix], second - 1).clock.gameMs).toBe(half * MIN);
  });

  it('an entry logged before the second half was started can be moved into it', () => {
    const pen = at(second - 1, end, { kind: 'penalty', side: 'for' });
    const edit = at(second + 9, 0, {
      kind: 'edit',
      supersedesId: pen.id,
      gameMs: (end + 1) * MIN,
    });
    expect(state([...halves, pen], second + 9).penalties.byPeriod[1]!.for).toBe(1);
    expect(state([...halves, pen, edit], second + 9).penalties.byPeriod).toEqual({
      2: { for: 1, against: 0 },
    });
    // Without a correction it stays where it was recorded: another device can run on unsynced.
    const ranOn = at(second - 1, end + 1, { kind: 'penalty', side: 'for' });
    expect(state([...halves, ranOn], second + 9).penalties.byPeriod[1]!.for).toBe(1);
  });

  it('the next game of a day is not affected by an overrun before it', () => {
    const g2 = second + half + 60;
    const card = at(g2 + half, 3 * half, { kind: 'card', team: 'them', colour: 'yellow' });
    const log = [
      ...halves,
      at(second + half, 2 * half, { kind: 'period_end', period: 2 }),
      at(g2, 2 * half, { kind: 'period_start', period: 3 }),
      card,
      at(g2 + end, 2 * half + end, { kind: 'period_end', period: 3 }),
      at(g2 + second, 3 * half, { kind: 'period_start', period: 4 }),
    ];
    const day = reduceDay(log, conf, T0 + (g2 + second + 1) * MIN);
    expect(dayMinutes(day).get(a!)!.perGame).toEqual([(end + half) * MIN, (end + 1) * MIN]);
    expect(day[1]!.state.sinBins[0]!.remainingMs).toBe((5 - over - 1) * MIN);
  });
});

it('property: however long the halves run, minutes and order follow the match', () => {
  const [a, b] = [uuidv7(), uuidv7()];
  const c15 = matchConfig('15s', null, { starters: [a], bench: [b] });
  const mins = (min: number, max: number) => fc.integer({ min: min * MIN, max: max * MIN });
  fc.assert(
    fc.property(
      mins(1, 55),
      mins(1, 20),
      mins(1, 55),
      fc.array(fc.nat({ max: 110 * MIN }), { maxLength: 12 }),
      (h1, ht, h2, plays) => {
        const p2 = h1 + ht;
        const total = h1 + h2;
        const log = [
          ev(T0, { kind: 'period_start', period: 1 }),
          ev(T0 + h1, { kind: 'period_end', period: 1 }, h1),
          ev(T0 + p2, { kind: 'period_start', period: 2 }, 40 * MIN),
          ev(T0 + p2 + h2, { kind: 'period_end', period: 2 }, 40 * MIN + h2),
        ];
        // Swap the two players at each moment of play, recorded the way match mode does.
        const times = [...new Set(plays.map((t) => t % total))].sort((x, y) => x - y);
        times.forEach((t, i) => {
          const wall = T0 + (t < h1 ? t : t + ht);
          const [offId, onId] = i % 2 ? [b!, a!] : [a!, b!];
          log.push(
            ev(
              wall,
              { kind: 'sub', team: 'us', offId, onId, type: 'tactical' },
              clockAt(log.slice(0, 4), c15, wall).gameMs,
            ),
          );
        });
        const s = reduceMatch([...log].reverse(), c15, T0 + p2 + h2 + 5 * MIN);
        expect(s.replacementsUsed).toBe(times.length);
        expect(Object.values(s.minutesPlayed).reduce((x, y) => x + y, 0)).toBe(total);
        expect(s.log.map((e) => e.wallAt)).toEqual(
          effectiveLog(log)
            .map((e) => e.wallAt)
            .sort((x, y) => x - y),
        );
      },
    ),
  );
});

describe('cards for a player already in the bin', () => {
  const [a, b] = [uuidv7(), uuidv7()];
  const conf = (redCardMode: 'permanent' | 'replace_after_20') =>
    matchConfig('15s', { redCardMode }, { starters: [a!], bench: [b!] });
  const ko = at(0, 0, { kind: 'period_start', period: 1 });
  const card = (min: number, colour: 'yellow' | 'red') =>
    at(min, min, { kind: 'card', team: 'us', colour, playerId: a! });
  const sub = (min: number) =>
    at(min, min, { kind: 'sub', team: 'us', offId: a!, onId: b!, type: 'tactical' });
  const run = (log: MatchEvent[], min: number, mode: 'permanent' | 'replace_after_20') =>
    reduceMatch([ko, ...log], conf(mode), T0 + min * MIN);

  it('a yellow corrected to red is one card and one player off', () => {
    const yellow = at(10, 10, { kind: 'card', team: 'them', colour: 'yellow' });
    const up = at(16, 10, {
      kind: 'edit',
      supersedesId: yellow.id,
      patch: { colour: 'red', mode: 'permanent' },
    });
    const s = run([yellow, up], 25, 'permanent');
    expect(s.onField).toEqual({ us: 15, them: 14 });
    expect(s.sinBins).toMatchObject([{ colour: 'red', permanent: true, issuedGameMs: 10 * MIN }]);
  });

  it('a red for a player in the bin replaces the yellow', () => {
    const s = run([card(10, 'yellow'), card(16, 'red')], 25, 'permanent');
    expect(s.onField.us).toBe(14);
    expect(s.sinBins.map((c) => c.colour)).toEqual(['red']);
    expect(s.minutesPlayed[a!]).toBe(10 * MIN);
  });

  it('a 20-minute red counts from the yellow it replaces, then allows a replacement', () => {
    const log = [card(10, 'yellow'), card(16, 'red')];
    expect(run(log, 25, 'replace_after_20').sinBins[0]!.remainingMs).toBe(5 * MIN);
    expect(run([...log, sub(29)], 35, 'replace_after_20').playing).toEqual([]);
    const s = run([...log, sub(30)], 35, 'replace_after_20');
    expect(s.playing).toEqual([b]);
    expect(s.onField.us).toBe(15);
  });

  it('a red after the yellow was served counts from the red', () => {
    const y = card(10, 'yellow');
    const back = at(20, 20, { kind: 'card_return', cardId: y.id });
    for (const log of [
      [y, card(30, 'red')], // nobody tapped "Return"
      [y, back, card(30, 'red')],
    ]) {
      const s = run(log, 35, 'replace_after_20');
      expect(s.onField.us).toBe(14);
      expect(s.sinBins[0]!.remainingMs).toBe(15 * MIN);
    }
  });

  it('the same yellow recorded on two devices is one player off', () => {
    const s = run([card(10, 'yellow'), card(10.1, 'yellow')], 12, 'permanent');
    expect(s.onField.us).toBe(14);
    expect(s.sinBins).toHaveLength(1);
    // Whichever of the two is tapped back, the player is back.
    const [y1, y2] = [card(10, 'yellow'), card(10.1, 'yellow')];
    for (const y of [y1, y2]) {
      const back = at(20, 20, { kind: 'card_return', cardId: y.id });
      const r = run([y1, y2, back], 22, 'permanent');
      expect(r.onField.us).toBe(15);
      expect(r.playing).toEqual([a]);
    }
    // A later one, after the first was served but never tapped back, starts a new bin.
    const again = run([card(10, 'yellow'), card(30, 'yellow')], 32, 'permanent');
    expect(again.onField.us).toBe(14);
    expect(again.sinBins[0]!.remainingMs).toBe(8 * MIN);
  });

  it('a return tapped on a device that missed the upgrade does not undo it', () => {
    const y = card(10, 'yellow');
    const mode = 'replace_after_20' as const;
    const up = at(16, 10, { kind: 'edit', supersedesId: y.id, patch: { colour: 'red', mode } });
    const back = at(20, 20, { kind: 'card_return', cardId: y.id });
    const s = run([y, up, back], 25, mode);
    expect(s.onField.us).toBe(14);
    expect(s.sinBins[0]!.remainingMs).toBe(5 * MIN);
  });

  it('two different players off count as two', () => {
    const them = (min: number, colour: 'yellow' | 'red') =>
      at(min, min, { kind: 'card', team: 'them', colour });
    expect(run([them(10, 'yellow'), them(12, 'red')], 14, 'permanent').onField.them).toBe(13);
  });
});

describe('putting back a removed entry', () => {
  it('voiding the void restores the entry itself, so what refers to it still does', () => {
    const [a, b] = [uuidv7(), uuidv7()];
    const conf = matchConfig('15s', null, { starters: [a!], bench: [b!] });
    const card = at(10, 10, { kind: 'card', team: 'us', colour: 'yellow', playerId: a! });
    const back = at(20, 20, { kind: 'card_return', cardId: card.id });
    const base = [at(0, 0, { kind: 'period_start', period: 1 }), card, back];
    const before = reduceMatch(base, conf, T0 + 30 * MIN);
    expect(before.sinBins).toEqual([]);

    const gone = at(31, 10, { kind: 'void', supersedesId: card.id });
    const undone = at(32, 10, { kind: 'void', supersedesId: gone.id });
    const goneAgain = at(33, 10, { kind: 'void', supersedesId: card.id });
    const ids = (log: MatchEvent[]) => effectiveLog(log).map((e) => e.id);
    expect(ids([...base, gone])).not.toContain(card.id);
    const after = reduceMatch([...base, gone, undone], conf, T0 + 30 * MIN);
    expect(after).toEqual(before);
    expect(ids([...base, gone, undone, goneAgain])).not.toContain(card.id);
  });

  it('a log that voids in a circle still reduces', () => {
    const x = uuidv7();
    const y = uuidv7();
    const log = [
      ev(T0, { kind: 'void', supersedesId: y }, 0, x),
      ev(T0 + 1, { kind: 'void', supersedesId: x }, 0, y),
    ];
    expect(effectiveLog(log)).toEqual([]);
  });
});

it('returning a carded replacement does not put an extra player on the field', () => {
  const [on, off] = [uuidv7(), uuidv7()];
  const c = matchConfig('15s', null, { starters: [on], bench: [off] });
  const card = ev(T0 + MIN, { kind: 'card', team: 'us', colour: 'yellow', playerId: off }, MIN);
  const s = reduceMatch(
    [
      ev(T0, { kind: 'period_start', period: 1 }),
      card,
      ev(T0 + 12 * MIN, { kind: 'card_return', cardId: card.id }, 12 * MIN),
    ],
    c,
    T0 + 20 * MIN,
  );
  expect(s.playing).toEqual([on]);
  expect(s.minutesPlayed[off] ?? 0).toBe(0);
  expect(s.onField.us).toBe(15);
});

it('a player sent off can not come back, even once a 20-minute red is replaced', () => {
  const [off, on, other] = [uuidv7(), uuidv7(), uuidv7()];
  const c = matchConfig(
    '15s',
    { redCardMode: 'replace_after_20' },
    { starters: [off, other], bench: [on] },
  );
  const sub = (min: number, offId: string, onId: string) =>
    ev(T0 + min * MIN, { kind: 'sub', team: 'us', offId, onId, type: 'tactical' }, min * MIN);
  const log = [
    ev(T0, { kind: 'period_start', period: 1 }),
    ev(T0 + 5 * MIN, { kind: 'card', team: 'us', colour: 'red', playerId: off }, 5 * MIN),
    sub(26, off, on),
    sub(30, other, off),
  ];
  const s = reduceMatch(log, c, T0 + 35 * MIN);
  expect(s.playing.sort()).toEqual([on, other].sort());
  expect(s.bench).toEqual([]);
  expect(s.minutesPlayed[off]).toBe(5 * MIN);
});

describe('a match left without its last whistle', () => {
  const c = matchConfig('15s', null, { starters: ['a'], bench: [] });
  const log = [
    ev(T0, { kind: 'period_start', period: 1 }),
    ev(T0 + 40 * MIN, { kind: 'period_end', period: 1 }, 40 * MIN),
    ev(T0 + 50 * MIN, { kind: 'period_start', period: 2 }, 40 * MIN),
    ev(T0 + 85 * MIN, { kind: 'score', team: 'us', type: 'try' }, 75 * MIN),
  ];
  const at = (min: number) => readAt(log, c, T0 + min * MIN);

  it('keeps running while it could still be going on, then is read as at its last entry', () => {
    expect(at(95)).toEqual({ at: T0 + 95 * MIN, unfinished: false }); // 5 over
    expect(at(125)).toEqual({ at: T0 + 85 * MIN, unfinished: true });
    expect(at(26 * 60)).toEqual({ at: T0 + 85 * MIN, unfinished: true });
    const s = reduceMatch(log, c, at(26 * 60).at);
    expect(s.minutesPlayed).toEqual({ a: 75 * MIN });
  });

  it('is left alone at half time and once it has ended', () => {
    expect(readAt(log.slice(0, 2), c, T0 + 100 * MIN).unfinished).toBe(false);
    const done = [...log, ev(T0 + 91 * MIN, { kind: 'period_end', period: 2 }, 81 * MIN)];
    expect(readAt(done, c, T0 + 900 * MIN).unfinished).toBe(false);
    expect(readAt([], c, T0).unfinished).toBe(false);
  });

  it('is noticed when it was left at half time', () => {
    expect(readAt(log.slice(0, 2), c, T0 + 900 * MIN)).toEqual({
      at: T0 + 40 * MIN,
      unfinished: true,
    });
  });

  it('gives nobody more minutes for what is put right or added the next day', () => {
    const next = T0 + 1500 * MIN;
    const fixes: MatchEvent[][] = [
      [ev(next, { kind: 'edit', supersedesId: log[3]!.id, patch: { type: 'penalty_goal' } })],
      [ev(next, { kind: 'penalty', side: 'for' }, 1490 * MIN)],
      [ev(next, { kind: 'period_end', period: 1 }, 40 * MIN)], // a phone that missed the restart
    ];
    for (const fix of fixes) {
      const all = [...log, ...fix];
      const r = readAt(all, c, next + 60 * MIN);
      expect(r).toEqual({ at: T0 + 85 * MIN, unfinished: true });
      expect(reduceMatch(all, c, r.at).minutesPlayed).toEqual({ a: 75 * MIN });
      expect(reduceDay(all, c, next, { settle: true })[0]!.state.minutesPlayed).toEqual({
        a: 75 * MIN,
      });
    }
    // The last whistle does count, however late: its time is asked for when it's tapped.
    const done = [...log, ev(next, { kind: 'period_end', period: 2 }, 81 * MIN)];
    expect(readAt(done, c, next + MIN).unfinished).toBe(false);
  });

  it('full time still ends a match whose half-time entries were removed', () => {
    const all = [log[0]!, ev(T0 + 80 * MIN, { kind: 'period_end', period: 2 }, 80 * MIN)];
    const s = reduceMatch(all, c, T0 + 900 * MIN);
    expect(s.clock.inPeriod).toBe(false);
    expect(s.minutesPlayed).toEqual({ a: 80 * MIN });
  });

  it("another phone's late half-time whistle does not end the second half", () => {
    const late = ev(T0 + 52 * MIN, { kind: 'period_end', period: 1 }, 42 * MIN);
    const all = [...log, late];
    const s = reduceMatch(all, c, T0 + 86 * MIN);
    expect(s.clock).toMatchObject({ period: 2, inPeriod: true, gameMs: 76 * MIN });
    expect(s.minutesPlayed).toEqual({ a: 76 * MIN });
  });

  it('is noticed when the clock was stopped and never started again', () => {
    const off = [...log, ev(T0 + 86 * MIN, { kind: 'time_off', reason: 'referee' }, 76 * MIN)];
    expect(readAt(off, c, T0 + 900 * MIN)).toEqual({ at: T0 + 86 * MIN, unfinished: true });
  });
});

describe('property: any log a match can produce', () => {
  const us = Array.from({ length: 5 }, () => uuidv7());
  const [starters, bench] = [us.slice(0, 3), us.slice(3)];
  const c = matchConfig('15s', null, { starters, bench });
  const player = fc.option(fc.constantFrom(...us), { nil: null });
  const team = fc.constantFrom('us' as const, 'them' as const);
  /** One tap. References are resolved against what was recorded before it. */
  const tap = fc.record({
    gap: fc.nat({ max: 6 * MIN }),
    ref: fc.nat(),
    /** Corrections only: a new time, sometimes. */
    time: fc.option(fc.nat({ max: 90 * MIN }), { nil: undefined }),
    what: fc.oneof(
      fc.record({
        kind: fc.constant('score' as const),
        team,
        type: fc.constantFrom(...SCORE_TYPES),
        playerId: player,
      }),
      fc.record({
        kind: fc.constant('penalty' as const),
        side: fc.constantFrom('for' as const, 'against' as const),
        outcome: fc.constantFrom('drop_22' as const, 'goal_line_drop' as const, null),
        zone: fc.constantFrom({ x: 0.1, y: 0.5 }, null),
      }),
      fc.record({
        kind: fc.constant('tally' as const),
        tally: fc.constantFrom('lineout_won' as const, 'scrum_lost' as const, 'tackle' as const),
        ball: fc.option(team, { nil: undefined }),
      }),
      fc.record({
        kind: fc.constant('card' as const),
        team,
        colour: fc.constantFrom('yellow' as const, 'red' as const),
        playerId: player,
      }),
      fc.record({
        kind: fc.constant('sub' as const),
        team: fc.constant('us' as const),
        offId: fc.constantFrom(...us),
        onId: fc.constantFrom(...us),
        type: fc.constantFrom('tactical' as const, 'temporary' as const),
      }),
      fc.constantFrom(
        ...(
          ['next', 'time_off', 'time_on', 'card_return', 'sub_return', 'edit', 'void'] as const
        ).map((kind) => ({ kind })),
      ),
    ),
  });

  /** Record the taps in order, as match mode does. */
  function record(taps: (typeof tap extends fc.Arbitrary<infer T> ? T : never)[]) {
    const log: MatchEvent[] = [];
    let wall = T0;
    const add = (payload: MatchPayload, gameMs?: number) =>
      log.push(ev(wall, payload, gameMs ?? clockAt(effectiveLog(log), c, wall).gameMs));
    add({ kind: 'period_start', period: 1 });
    for (const { gap, ref, time, what } of taps) {
      wall += gap + 1;
      const clock = clockAt(effectiveLog(log), c, wall);
      const pick = (kinds: string[]) => {
        const of = log.filter((e) => kinds.includes(e.payload.kind));
        return of[ref % Math.max(1, of.length)]?.id;
      };
      if (what.kind === 'next') {
        if (clock.inPeriod) add({ kind: 'period_end', period: clock.period });
        else if (clock.period < 2) add({ kind: 'period_start', period: 2 }, 40 * MIN);
      } else if (what.kind === 'time_off') add({ kind: 'time_off', reason: 'referee' });
      else if (what.kind === 'time_on') add({ kind: 'time_on' });
      else if (what.kind === 'card_return') {
        const id = pick(['card']);
        if (id) add({ kind: 'card_return', cardId: id });
      } else if (what.kind === 'sub_return') {
        const id = pick(['sub']);
        if (id) add({ kind: 'sub_return', subId: id });
      } else if (what.kind === 'edit') {
        const id = pick(['score', 'penalty', 'tally', 'card', 'sub', 'period_end']);
        if (id) add({ kind: 'edit', supersedesId: id, gameMs: time, patch: {} });
      } else if (what.kind === 'void') {
        // Not the kick-off itself; voiding a void is "redo".
        const id = pick(['score', 'penalty', 'tally', 'card', 'sub', 'time_off', 'void']);
        if (id) add({ kind: 'void', supersedesId: id });
      } else add(what as MatchPayload);
    }
    return { log, end: wall + MIN };
  }

  it('adds up, whatever was corrected, and comes out the same on every device', () => {
    fc.assert(
      fc.property(fc.array(tap, { maxLength: 60 }), fc.nat(), (taps, cut) => {
        const { log, end } = record(taps);
        const s = reduceMatch(log, c, end);
        const kept = effectiveLog(log);

        // Nothing recorded goes missing, and nothing appears from nowhere.
        expect(s.log.map((e) => e.id).sort()).toEqual(kept.map((e) => e.id).sort());

        const sum = { us: 0, them: 0 };
        const pens = { for: 0, against: 0 };
        let set = 0;
        for (const { payload: p } of kept) {
          if (p.kind === 'score') sum[p.team] += pointsFor(p.type, c.points);
          if (p.kind === 'penalty') pens[p.side] += 1;
          if (p.kind === 'tally' && p.tally !== 'tackle') set += 1;
        }
        expect(s.score).toEqual(sum);
        const last = s.progression.at(-1);
        if (last) expect({ us: last.us, them: last.them }).toEqual(sum);
        expect({ for: s.penalties.for, against: s.penalties.against }).toEqual(pens);
        const halves = Object.values(s.penalties.byPeriod);
        expect(halves.reduce((n, h) => n + h.for + h.against, 0)).toBe(pens.for + pens.against);
        const split = Object.values(s.setPiece).flatMap((x) => Object.values(x));
        expect(split.reduce((n, x) => n + x.won + x.lost, 0)).toBe(set);

        // The halves in the log run in order, and agree with the totals.
        const order = s.log.map((e) => s.periodOf[e.id]!);
        expect(order).toEqual([...order].sort((x, y) => x - y));
        for (const [p, n] of Object.entries(s.penalties.byPeriod))
          expect(
            s.log.filter((e) => e.payload.kind === 'penalty' && s.periodOf[e.id] === Number(p)),
          ).toHaveLength(n.for + n.against);

        // Nobody plays longer than the match, or is on the field twice.
        for (const ms of Object.values(s.minutesPlayed)) {
          expect(ms).toBeGreaterThanOrEqual(0);
          expect(ms).toBeLessThanOrEqual(s.clock.playMs);
        }
        expect(new Set(s.playing).size).toBe(s.playing.length);
        expect(s.playing.length).toBeLessThanOrEqual(starters.length);
        expect(s.playing.filter((id) => s.bench.includes(id))).toEqual([]);

        // A device that got the entries in another order, over the wire, agrees.
        const at = log.length ? cut % log.length : 0;
        const wire = JSON.parse(JSON.stringify([...log.slice(at), ...log.slice(0, at)]));
        expect(reduceMatch(wire, c, end)).toEqual(s);
      }),
      { numRuns: 400 },
    );
  });
});
