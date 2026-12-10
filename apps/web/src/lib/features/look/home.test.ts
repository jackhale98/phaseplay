import { describe, expect, it } from 'vitest';
import type { TeamEvent } from '@phaseplay/shared';
import { pickStrip, pickTop } from './home';

const H = 3600e3;
const D = 24 * H;
// Tuesday 8 Dec 2026, 09:00 London.
const now = Date.UTC(2026, 11, 8, 9);
const tz = 'Europe/London';
const ev = (type: TeamEvent['type'], startsAt: number): TeamEvent =>
  ({ id: `${type}-${startsAt}`, type, startsAt, title: type }) as TeamEvent;

const tueTraining = ev('training', now + 10 * H); // tonight 19:00
const thuTraining = ev('training', now + 2 * D + 10 * H);
const satMatch = ev('match', now + 4 * D + 5 * H);
const social = ev('social', now + 1 * D);

describe('pickTop', () => {
  it('puts anything on today first', () => {
    expect(pickTop([tueTraining, thuTraining, satMatch], tz, now)).toBe(tueTraining);
  });
  it("otherwise puts this week's game on top", () => {
    const wed = now + D;
    expect(pickTop([thuTraining, satMatch], tz, wed)).toBe(satMatch);
    expect(pickTop([social, thuTraining, satMatch], tz, now)).toBe(satMatch);
  });
  it('counts tournaments as games', () => {
    const t = ev('tournament', now + 3 * D);
    expect(pickTop([thuTraining, t], tz, now)).toBe(t);
  });
  it('falls back to the soonest event when no game is within a week', () => {
    const far = ev('match', now + 9 * D);
    expect(pickTop([thuTraining, far], tz, now)).toBe(thuTraining);
    expect(pickTop([], tz, now)).toBeUndefined();
  });
});

describe('pickStrip', () => {
  it('shows the next game under a practice, and the next practice under a game', () => {
    const next = [tueTraining, thuTraining, satMatch];
    expect(pickStrip(next, tueTraining)).toBe(satMatch);
    expect(pickStrip(next, satMatch)).toBe(tueTraining);
    expect(pickStrip([social], social)).toBeUndefined();
    expect(pickStrip(next, undefined)).toBeUndefined();
  });
});
