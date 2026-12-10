import { describe, expect, it } from 'vitest';
import { dayOfMonth, weekdayShort } from './format';

// Sat 12 Dec 2026, 23:30 in London; already Sunday the 13th in Auckland.
const ms = Date.UTC(2026, 11, 12, 23, 30);

describe('programme date column', () => {
  it('uses the team timezone', () => {
    expect(dayOfMonth(ms, 'Europe/London')).toBe('12');
    expect(dayOfMonth(ms, 'Pacific/Auckland')).toBe('13');
    expect(weekdayShort(ms, 'Europe/London')).toMatch(/^Sat/);
    expect(weekdayShort(ms, 'Pacific/Auckland')).toMatch(/^Sun/);
  });

  it('gives the bare day number', () => {
    expect(dayOfMonth(Date.UTC(2026, 11, 5, 12), 'UTC')).toMatch(/^\d{1,2}$/);
  });
});
