/** Two people editing one event: which of my changes would undo one of theirs? */
import { sameJson } from '#lib/data/same';

/** Fields that only make sense together, with the words the form uses for them. */
const PARTS: [label: string, keys: string[]][] = [
  ['date or time', ['startsAt', 'timeTbd', 'meetAt', 'endsAt', 'options']],
  ['location', ['locationName', 'locationUrl']],
  ['name', ['title', 'opponent']],
  ['type', ['type']],
  ['format or match settings', ['format', 'settings']],
  ['notes', ['notes']],
  ['reply deadline', ['rsvpDeadline', 'answerBy']],
  ['players needed', ['target', 'checkPositions']],
];
type Fields = Record<string, unknown>;

/**
 * `was` is the event as the form opened, `now` as it is, `patch` what I changed. Returns the parts
 * we both changed (differently). Everything else can be saved side by side.
 */
export function clashes(was: Fields, now: Fields, patch: Fields): string[] {
  const differ = (a: unknown, b: unknown) => !sameJson(a ?? null, b ?? null);
  return PARTS.filter(
    ([, keys]) =>
      keys.some((k) => k in patch && differ(patch[k], now[k])) &&
      keys.some((k) => differ(was[k], now[k])),
  ).map(([label]) => label);
}
