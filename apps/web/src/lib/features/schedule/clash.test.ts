import { describe, expect, it } from 'vitest';
import { clashes } from './clash';

const was = {
  title: 'v Rivals',
  startsAt: 100,
  meetAt: 90,
  endsAt: null,
  locationName: 'Home',
  notes: null,
  settings: { halfMinutes: 40, sinBinMinutes: 10 },
};

describe('two people editing one event', () => {
  it('changes to different things sit side by side', () => {
    expect(clashes(was, { ...was, locationName: 'Away' }, { startsAt: 200 })).toEqual([]);
    expect(clashes(was, was, { startsAt: 200, notes: 'x' })).toEqual([]);
  });
  it('names what both changed', () => {
    const now = { ...was, startsAt: 150, locationName: 'Away' };
    expect(clashes(was, now, { startsAt: 200, notes: 'x' })).toEqual(['date or time']);
    expect(clashes(was, now, { startsAt: 200, locationName: 'Park' })).toEqual([
      'date or time',
      'location',
    ]);
  });
  it('treats start, meet and finish as one', () => {
    expect(clashes(was, { ...was, startsAt: 150 }, { meetAt: 80 })).toEqual(['date or time']);
  });
  it('the same change made twice is no clash', () => {
    expect(clashes(was, { ...was, notes: 'Bring kit' }, { notes: 'Bring kit' })).toEqual([]);
    const settings = { sinBinMinutes: 7, halfMinutes: 35 };
    expect(
      clashes(was, { ...was, settings }, { settings: { halfMinutes: 35, sinBinMinutes: 7 } }),
    ).toEqual([]);
  });
});
