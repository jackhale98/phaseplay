import { isGame, type TeamEvent } from '@phaseplay/shared';
import { ymd } from '#lib/format';

/** A game this close takes the top of Home (match week). */
export const MATCH_WEEK_MS = 7 * 86400e3;

/**
 * Programme look, Home's top spot (docs/design.md §Looks): anything on today, else a game in the
 * next 7 days, else the soonest event. `next` is the upcoming list in schedule order.
 */
export function pickTop(next: TeamEvent[], tz: string, now = Date.now()): TeamEvent | undefined {
  const first = next[0];
  if (!first) return undefined;
  if (ymd(first.startsAt, tz) === ymd(now, tz)) return first;
  return next.find((e) => isGame(e.type) && e.startsAt - now < MATCH_WEEK_MS) ?? first;
}

/** The strip under the band: the next game when something else is on top, else the next practice. */
export function pickStrip(next: TeamEvent[], top: TeamEvent | undefined): TeamEvent | undefined {
  if (!top) return undefined;
  return isGame(top.type)
    ? next.find((e) => e !== top && e.type === 'training')
    : next.find((e) => e !== top && isGame(e.type));
}
