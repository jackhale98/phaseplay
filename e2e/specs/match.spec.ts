import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { test, expect, openTeam, uuid, type TeamFixture } from '../fixtures';

const FIRST = [
  'Alex',
  'Ben',
  'Cal',
  'Dan',
  'Eli',
  'Finn',
  'Gus',
  'Hal',
  'Ivo',
  'Jack',
  'Kai',
  'Leo',
  'Max',
  'Ned',
  'Oli',
  'Pat',
  'Rob',
  'Sid',
  'Tom',
  'Uri',
  'Vic',
  'Wes',
  'Zac',
];
const BENCH_POS = [2, 1, 3, 4, 7, 9, 10, 13];

/** A game with 23 players on a team sheet (15 + 8) or a 7s tournament (7 + 5). */
async function setup(team: TeamFixture, kind: 'match' | 'tournament' = 'match') {
  const eventId = uuid();
  const seven = kind === 'tournament';
  const n = seven ? 12 : 23;
  const members = FIRST.slice(0, n).map((f, i) => ({
    id: uuid(),
    displayName: `${f} Test`,
    jersey: i + 1,
    positions: [i < 15 ? i + 1 : BENCH_POS[i - 15]!],
  }));
  await team.post(`/teams/${team.teamId}/events`, {
    id: eventId,
    type: kind,
    title: seven ? 'Summer 7s' : 'League',
    startsAt: Date.now() - 30 * 60e3,
    opponent: 'Harlow',
    format: seven ? '7s' : '15s',
  });
  for (const m of members) await team.post(`/teams/${team.teamId}/members`, m);
  await team.post(
    `/teams/${team.teamId}/sheets/${uuid()}`,
    {
      eventId,
      format: seven ? '7s' : '15s',
      replacements: seven ? 5 : 8,
      slots: Object.fromEntries(members.map((m, i) => [String(i + 1), m.id])),
    },
    'PUT',
  );
  return { eventId, members };
}

const timer = (page: Page) => page.getByRole('timer');
/** Freeze the page clock so fast-forwards are exact. */
async function freeze(page: Page) {
  const t = await page.evaluate(() => Date.now());
  await page.clock.pauseAt(t + 1000);
}
const action = (page: Page, name: string) =>
  page.getByRole('group', { name: 'Record' }).getByRole('button', { name, exact: true });

async function openRecorder(page: Page, team: TeamFixture, eventId: string) {
  await openTeam(page, team.teamId, `/events/${eventId}/match`);
  await expect(page.getByRole('heading', { name: /v Harlow/ })).toBeVisible();
  await expect(page.getByText('All synced')).toBeVisible();
}

test('a full match recorded in airplane mode syncs exactly once on reconnect', async ({
  page,
  context,
  team,
}) => {
  const { eventId } = await setup(team);
  const matchPath = `/teams/${team.teamId}/events/${eventId}/match`;
  const delivered: string[] = [];
  page.on('requestfinished', async (req) => {
    if (req.method() !== 'POST' || !req.url().endsWith(matchPath)) return;
    if ((await req.response())?.ok())
      delivered.push(...(req.postDataJSON().events as { id: string }[]).map((e) => e.id));
  });
  await openRecorder(page, team, eventId);

  await context.setOffline(true);
  await expect(page.getByText('Offline. Saved on this device')).toBeVisible();

  await page.getByRole('button', { name: 'Kick off' }).click();
  await expect(page.getByText('Running', { exact: true })).toBeVisible();

  await action(page, 'Score').click();
  await page.getByRole('dialog', { name: 'Score' }).getByRole('button', { name: /^Try/ }).click();
  const who = page.getByRole('dialog', { name: 'Try: who?' });
  await who.getByRole('button', { name: /^Ned Test/ }).click();
  await who.getByRole('button', { name: 'Save try' }).click();
  const conv = page.getByRole('dialog', { name: 'Conversion?' });
  await conv.getByRole('button', { name: /^Jack Test/ }).click();
  await conv.getByRole('button', { name: /^Made/ }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText('TRFC 7, Harlow 0.')).toBeVisible();

  await action(page, 'Card').click();
  await page
    .getByRole('dialog', { name: 'Card' })
    .getByRole('button', { name: 'Yellow card' })
    .click();
  await expect(page.getByText(/Players on the field: 15 v 14/)).toBeVisible();

  await action(page, 'Sub').click();
  const sub = page.getByRole('dialog', { name: 'Substitution' });
  await sub
    .getByRole('group', { name: 'Off' })
    .getByRole('button', { name: /^Alex Test/ })
    .click();
  await sub
    .getByRole('group', { name: 'On' })
    .getByRole('button', { name: /^Pat Test/ })
    .click();
  await sub.getByRole('button', { name: 'Pat on for Alex' }).click();
  await expect(
    page.getByRole('complementary').getByText('Pat Test on for Alex Test', { exact: true }),
  ).toBeVisible();

  await page.getByRole('button', { name: 'Half time' }).click();
  await expect(page.getByRole('button', { name: 'Start 2nd half' })).toBeVisible();
  expect(delivered).toEqual([]);

  await context.setOffline(false);
  await expect(page.getByText('All synced')).toBeVisible({ timeout: 15_000 });

  // Local-first: with the server log unreachable, a reload still shows the whole match.
  await page.route(`**${matchPath}`, (r) =>
    r.request().method() === 'GET' ? r.abort() : r.continue(),
  );
  await page.reload();
  await expect(page.getByText('TRFC 7, Harlow 0.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start 2nd half' })).toBeVisible();
  await page.unroute(`**${matchPath}`);

  const viewer = await team.join('coach', 'Second Device');
  const res = await viewer.api.get(`/api/v1${matchPath}`);
  expect(res.ok()).toBeTruthy();
  const { events } = (await res.json()) as {
    events: { id: string; payload: { kind: string; team?: string; type?: string } }[];
  };
  expect(events.map((e) => e.payload.kind)).toEqual([
    'period_start',
    'score',
    'score',
    'card',
    'sub',
    'period_end',
  ]);
  expect(new Set(events.map((e) => e.id)).size).toBe(events.length);
  expect([...delivered].sort()).toEqual(events.map((e) => e.id).sort());
  const pts: Record<string, number> = { try: 5, conversion: 2 };
  const us = events
    .filter((e) => e.payload.kind === 'score' && e.payload.team === 'us')
    .reduce((n, e) => n + (pts[e.payload.type!] ?? 0), 0);
  expect(us).toBe(7);

  // The second device sees the same score in the summary.
  await openTeam(viewer.page, team.teamId, `/events/${eventId}/match/summary`);
  await expect(viewer.page.getByRole('region', { name: 'Final score' })).toContainText('7');
});

test('game clock is derived from timestamps (10 minutes fast-forward)', async ({ page, team }) => {
  const { eventId } = await setup(team);
  await page.clock.install();
  await openRecorder(page, team, eventId);
  await freeze(page);
  await page.getByRole('button', { name: 'Kick off' }).click();
  await expect(timer(page)).toHaveText('00:00');
  await page.clock.fastForward('10:00');
  await expect(timer(page)).toHaveText('10:00');
  await page.clock.fastForward('30:00');
  await expect(timer(page)).toHaveText('40:00');
  await expect(page.getByText('Real time 40:00')).toBeVisible();
});

test('sin-bin timers pause during time off', async ({ page, team }) => {
  const { eventId } = await setup(team);
  await page.clock.install();
  await openRecorder(page, team, eventId);
  await freeze(page);
  await page.getByRole('button', { name: 'Kick off' }).click();
  await action(page, 'Card').click();
  await page
    .getByRole('dialog', { name: 'Card' })
    .getByRole('button', { name: 'Yellow card' })
    .click();
  const bin = page.getByRole('list', { name: 'Sin bin' });
  await expect(bin).toContainText('10:00');

  await page.clock.fastForward('03:00');
  await expect(bin).toContainText('07:00');
  await action(page, 'Stoppage').click();
  await page
    .getByRole('dialog', { name: 'Time off' })
    .getByRole('button', { name: 'Referee time off' })
    .click();
  await expect(page.getByText('Time off · Referee time off', { exact: true })).toBeVisible();
  await page.clock.fastForward('02:00');
  await expect(page.getByText('Stopped 02:00')).toBeVisible();
  await expect(timer(page)).toHaveText('03:00');
  await expect(bin).toContainText('07:00');

  await action(page, 'Time on').click();
  await page.clock.fastForward('01:00');
  await expect(bin).toContainText('06:00');
  await expect(timer(page)).toHaveText('04:00');

  // Runs out after the rest of the 10 minutes on the game clock, then prompts to return.
  await page.clock.fastForward('06:00');
  const due = page.getByRole('alert').filter({ hasText: 'can come back on' });
  await expect(due).toBeVisible();
  await due.getByRole('button', { name: 'Return player' }).click();
  await expect(page.getByText(/Players on the field: 15 v 15/)).toBeVisible();
});

test('a first half that runs over keeps sin bins and halves straight', async ({ page, team }) => {
  const { eventId } = await setup(team);
  await page.clock.install();
  await openRecorder(page, team, eventId);
  await freeze(page);
  await page.getByRole('button', { name: 'Kick off' }).click();
  await page.clock.fastForward('39:00');
  await action(page, 'Card').click();
  await page
    .getByRole('dialog', { name: 'Card' })
    .getByRole('button', { name: 'Yellow card' })
    .click();
  await page.clock.fastForward('04:00');
  await action(page, 'Penalty').click();
  const pen = page.getByRole('dialog', { name: 'Penalty' });
  await pen.getByRole('button', { name: 'Offside' }).click();
  await pen.getByRole('button', { name: 'Save penalty' }).click();
  await page.clock.fastForward('01:00');
  await expect(timer(page)).toHaveText('44:00');
  await page.getByRole('button', { name: 'Half time' }).click();

  await expect(page.getByRole('button', { name: 'Start 2nd half' })).toBeVisible();

  // Five minutes served before the break: five left, through half time and at the restart.
  const bin = page.getByRole('list', { name: 'Sin bin' });
  await expect(bin).toContainText('05:00');
  await page.clock.fastForward('10:00');
  await expect(bin).toContainText('05:00');
  await page.getByRole('button', { name: 'Start 2nd half' }).click();
  await expect(timer(page)).toHaveText('40:00');
  await expect(bin).toContainText('05:00');
  await page.clock.fastForward('02:00');
  await expect(timer(page)).toHaveText('42:00');
  await expect(bin).toContainText('03:00');

  // The 43:00 penalty stays in the first half, though the clock has been past 40:00 twice.
  await expect(page.getByText('All synced')).toBeVisible();
  await openTeam(page, team.teamId, `/events/${eventId}/match/summary`);
  const pens = page.getByRole('region', { name: 'Penalties', exact: true });
  await expect(pens).toContainText('1st half: 0 for, 1 against');
  await expect(pens).not.toContainText('2nd half');
});

test('a yellow upgraded to red is still one player off', async ({ page, team, axe }) => {
  const { eventId } = await setup(team);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openRecorder(page, team, eventId);
  await page.getByRole('button', { name: 'Kick off' }).click();
  await action(page, 'Card').click();
  const sheet = page.getByRole('dialog', { name: 'Card' });
  await sheet.getByRole('button', { name: 'Yellow card' }).click();
  await expect(page.getByText(/Players on the field: 15 v 14/)).toBeVisible();

  await action(page, 'Card').click();
  await expect(sheet.getByRole('region', { name: 'In the sin bin' })).toContainText('Harlow');
  await axe(page);
  await sheet.getByRole('button', { name: 'Upgrade to red' }).click();
  await expect(page.getByText(/Players on the field: 15 v 14/)).toBeVisible();
  const bin = page.getByRole('list', { name: 'Sin bin' });
  await expect(bin.getByRole('listitem')).toHaveCount(1);
  await expect(bin).toContainText('Off');

  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(bin).toContainText(/0?9:\d\d|10:00/);
  await expect(page.getByText(/Players on the field: 15 v 14/)).toBeVisible();

  // Long after the toast has gone, the entry itself can be put right.
  const edit = page.getByRole('dialog', { name: /^Edit (Yellow|Red) card/ });
  await page.getByRole('button', { name: /^Edit Yellow card/ }).click();
  await edit.getByRole('radio', { name: 'Red' }).click();
  await axe(page);
  await edit.getByRole('button', { name: 'Save changes' }).click();
  await expect(bin).toContainText('Off');
  await page.getByRole('button', { name: /^Edit Red card/ }).click();
  await edit.getByRole('radio', { name: 'Yellow' }).click();
  await edit.getByRole('button', { name: 'Save changes' }).click();
  await expect(bin).toContainText(/0?9:\d\d|10:00/);
});

test('putting back a removed card leaves its sin bin served', async ({ page, team }) => {
  const { eventId } = await setup(team);
  await page.clock.install();
  await openRecorder(page, team, eventId);
  await freeze(page);
  await page.getByRole('button', { name: 'Kick off' }).click();
  await action(page, 'Card').click();
  await page
    .getByRole('dialog', { name: 'Card' })
    .getByRole('button', { name: 'Yellow card' })
    .click();
  await page.clock.fastForward('10:00');
  await page.getByRole('alert').getByRole('button', { name: 'Return player' }).click();
  await expect(page.getByText(/Players on the field: 15 v 15/)).toBeVisible();

  const entry = page.getByRole('button', { name: /^Edit Yellow card/ });
  await entry.click();
  await page
    .getByRole('dialog', { name: /^Edit Yellow card/ })
    .getByRole('button', { name: 'Remove' })
    .click();
  await expect(entry).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(entry).toBeVisible();
  await expect(page.getByText(/Players on the field: 15 v 15/)).toBeVisible();
  await expect(page.getByRole('list', { name: 'Sin bin' })).toHaveCount(0);
});

test('someone who can record but not edit events is not offered match settings', async ({
  page,
  team,
}) => {
  const { eventId } = await setup(team);
  await openRecorder(page, team, eventId);
  await expect(page.getByRole('button', { name: 'Match settings' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Change', exact: true })).toBeVisible();

  await team.post(
    `/teams/${team.teamId}/role-permissions`,
    { coach: [], manager: [], player: ['match.record'] },
    'PUT',
  );
  const player = await team.join('player', 'Jess Player');
  await openTeam(player.page, team.teamId, `/events/${eventId}/match`);
  await expect(player.page.getByRole('button', { name: 'Kick off' })).toBeEnabled();
  await expect(player.page.getByText('2 × 40 min halves')).toBeVisible();
  await expect(player.page.getByRole('button', { name: 'Match settings' })).toHaveCount(0);
  await expect(player.page.getByRole('button', { name: 'Change', exact: true })).toHaveCount(0);
});

test.describe('starting a match before its log is in', () => {
  // These hold answers back; a service worker would answer around them.
  test.use({ serviceWorkers: 'block' });

  test('a match already under way elsewhere is not kicked off again', async ({ page, team }) => {
    const { eventId } = await setup(team);
    const path = `/teams/${team.teamId}/events/${eventId}/match`;
    await team.post(path, {
      events: [
        {
          id: uuid(),
          seq: 0,
          payload: { kind: 'period_start', period: 1 },
          gameMs: 0,
          wallAt: Date.now() - 5 * 60e3,
        },
      ],
    });
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    await page.route(`**${path}`, async (r) => {
      await held;
      await r.continue();
    });
    await openTeam(page, team.teamId, `/events/${eventId}/match`);
    await expect(page.getByRole('button', { name: 'Kick off' })).toBeDisabled();
    release();
    await expect(page.getByRole('button', { name: 'Half time' })).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Kick off' })).toHaveCount(0);
  });

  test('a match started elsewhere while this screen was open is not kicked off again', async ({
    page,
    team,
  }) => {
    const { eventId } = await setup(team);
    const path = `/teams/${team.teamId}/events/${eventId}/match`;
    await openRecorder(page, team, eventId);
    await expect(page.getByRole('button', { name: 'Kick off' })).toBeEnabled();
    await team.post(path, {
      events: [
        {
          id: uuid(),
          seq: 0,
          payload: { kind: 'period_start', period: 1 },
          gameMs: 0,
          wallAt: Date.now() - 5 * 60e3,
        },
      ],
    });
    await page.getByRole('button', { name: 'Kick off' }).click();
    await expect(page.getByRole('button', { name: 'Half time' })).toBeEnabled();
    await expect(timer(page)).toHaveText(/^05:/);
    const { events } = await team.post(path, undefined, 'GET');
    expect(events).toHaveLength(1);
  });

  test('a server that never answers does not hold up the kick-off', async ({ page, team }) => {
    const { eventId } = await setup(team);
    await page.route(`**/teams/${team.teamId}/events/${eventId}/match`, () => {});
    await openTeam(page, team.teamId, `/events/${eventId}/match`);
    await expect(page.getByRole('button', { name: 'Kick off' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Kick off' })).toBeEnabled({ timeout: 8000 });
  });
});

test('undo last and edit an entry (recorder is accessible)', async ({ page, team, axe }) => {
  const { eventId } = await setup(team);
  // Sheets animate in; measure contrast on the settled UI.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openRecorder(page, team, eventId);
  await axe(page);
  await page.getByRole('button', { name: 'Kick off' }).click();
  await action(page, 'Score').click();
  await page.getByRole('dialog', { name: 'Score' }).getByRole('radio', { name: 'Harlow' }).click();
  await page
    .getByRole('dialog', { name: 'Score' })
    .getByRole('button', { name: /^Penalty goal/ })
    .click();
  await expect(page.getByText('Harlow 3.')).toBeVisible();
  await page.getByRole('button', { name: 'Undo last' }).click();
  await expect(page.getByText('Harlow 0.')).toBeVisible();

  await axe(page);
  await action(page, 'Penalty').click();
  const pen = page.getByRole('dialog', { name: 'Penalty' });
  await expect(pen.getByRole('button', { name: 'Save penalty' })).toBeVisible();
  await axe(page);
  await pen.getByRole('button', { name: 'Offside' }).click();
  await pen.getByRole('button', { name: 'Their 22, middle' }).click();
  await pen.getByRole('button', { name: 'Save penalty' }).click();
  await page.getByRole('button', { name: /^Edit Penalty to Harlow/ }).click();
  const edit = page.getByRole('dialog', { name: /^Edit Penalty/ });
  await edit.getByLabel('Game time').fill('12:30');
  await edit.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('button', { name: 'Edit Penalty to Harlow at 12:30' })).toBeVisible();
});

test('penalty positions, whose ball it was and drop-outs reach the report, which can be saved', async ({
  page,
  team,
  axe,
}) => {
  const { eventId } = await setup(team);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openRecorder(page, team, eventId);
  await page.getByRole('button', { name: 'Kick off' }).click();
  for (const outcome of ['22 drop-out', 'Goal-line drop-out']) {
    await action(page, 'Penalty').click();
    const pen = page.getByRole('dialog', { name: 'Penalty' });
    await pen.getByRole('button', { name: outcome }).click();
    await pen.getByRole('button', { name: 'Their 22, middle' }).click();
    await pen.getByRole('button', { name: 'Save penalty' }).click();
    await expect(page.getByText(`Their 22, middle · ${outcome}`, { exact: true })).toBeVisible();
  }
  // Naming the player afterwards isn't correcting the time: it keeps its time of day (below).
  await page
    .getByRole('button', { name: /^Edit Penalty to Harlow/ })
    .last()
    .click();
  const fix = page.getByRole('dialog', { name: /^Edit Penalty/ });
  await fix.getByRole('button', { name: /^Ned Test/ }).click();
  await fix.getByRole('button', { name: 'Save changes' }).click();
  await expect(fix).toBeHidden();
  await action(page, 'Tallies').click();
  const tallies = page.getByRole('dialog', { name: 'Tallies' });
  await expect(tallies.getByText('Restarts')).toHaveCount(0);
  await tallies.getByRole('button', { name: /^Lineout won, our throw/ }).click();
  await tallies.getByRole('button', { name: /^Lineout won, their throw/ }).click();
  await tallies.getByRole('button', { name: /^Lineout lost, their throw/ }).click();
  await tallies.getByRole('button', { name: /^Scrum lost, our put-in/ }).click();
  await expect(
    tallies.getByRole('button', { name: 'Lineout won, their throw, 1 so far' }),
  ).toBeVisible();
  await axe(page);
  await expect(page.getByText('All synced')).toBeAttached();

  // The copy on the device has everything too, not only the server's.
  const kept = await page.evaluate(
    (id) =>
      new Promise<number>((resolve, reject) => {
        const open = indexedDB.open('phaseplay');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const get = open.result.transaction('match').objectStore('match').get(id);
          get.onsuccess = () => resolve(get.result?.events.length ?? 0);
          get.onerror = () => reject(get.error);
        };
      }),
    eventId,
  );
  expect(kept).toBe(8);

  await openTeam(page, team.teamId, `/events/${eventId}/match/summary`);
  const where = page.getByRole('region', { name: 'Where the penalties were' });
  await expect(where.getByRole('img', { name: /^2 penalties plotted/ })).toBeVisible();
  // Same zone, but both can be seen.
  const xs = await where
    .locator('svg.dots rect')
    .evaluateAll((r) => r.map((x) => x.getAttribute('x')));
  expect(new Set(xs).size).toBe(2);
  const set = page.getByRole('region', { name: 'Set piece and tallies' });
  await expect(set.getByRole('row', { name: 'Lineouts, our throw 1 0 100%' })).toBeVisible();
  await expect(set.getByRole('row', { name: 'Lineouts, their throw 1 1 50%' })).toBeVisible();
  await expect(set.getByText('Restarts')).toHaveCount(0);
  await axe(page);

  // Phones offer the share sheet; without one (here) it downloads.
  await page.evaluate(() => Object.defineProperty(navigator, 'canShare', { value: undefined }));
  const [pdf] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Full report (PDF)' }).click(),
  ]);
  expect(pdf.suggestedFilename()).toMatch(/^TRFC-v-Harlow-\d{4}-\d\d-\d\d-match-report\.pdf$/);
  expect((await readFile(await pdf.path())).subarray(0, 5).toString()).toBe('%PDF-');
  const [csv] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Match log and times (CSV)' }).click(),
  ]);
  const text = await readFile(await csv.path(), 'utf8');
  expect(text).toContain('Half,Game clock,Time of day,What,Details,Score');
  expect(text).toMatch(
    /1st half,00:\d\d,.+,Penalty to Harlow,"Ned Test · Their 22, middle · 22 drop-out",/,
  );
});

test('a double tap records one thing, and never the next one', async ({ page, team }) => {
  const { eventId } = await setup(team);
  await openRecorder(page, team, eventId);
  const log = page.getByRole('region', { name: 'Match log' }).getByRole('listitem');
  await page.getByRole('button', { name: 'Kick off' }).dblclick();
  await expect(page.getByText('Running', { exact: true })).toBeVisible();
  await expect(log).toHaveCount(1);
  await action(page, 'Penalty').click();
  await page
    .getByRole('dialog', { name: 'Penalty' })
    .getByRole('button', { name: 'Save penalty' })
    .dblclick();
  await page.keyboard.press('Escape');
  await expect(log).toHaveCount(2);
  await page.getByRole('button', { name: 'Half time' }).dblclick();
  await expect(page.getByRole('button', { name: 'Start 2nd half' })).toBeVisible();
  await expect(log).toHaveCount(3);
  await page.waitForTimeout(700);
  await expect(log).toHaveCount(3);
});

test('a forgotten full time asks when it really ended, and is said until then', async ({
  page,
  team,
}) => {
  const { eventId } = await setup(team);
  await page.clock.install();
  await openRecorder(page, team, eventId);
  await page.getByRole('button', { name: 'Kick off' }).click();
  await page.clock.fastForward('40:00');
  await page.getByRole('button', { name: 'Half time' }).click();
  await page.clock.runFor(1000);
  await page.goto(`/events/${eventId}/match/summary`);
  await expect(page.getByRole('region', { name: 'Final score' })).toContainText('Half time');
  await expect(page.getByRole('region', { name: 'Final score' })).not.toContainText(
    /Win|Loss|Draw/,
  );
  await page.goto(`/events/${eventId}/match`);
  await page.getByRole('button', { name: 'Start 2nd half' }).click();
  await page.clock.fastForward('30:00');
  await action(page, 'Penalty').click();
  await page
    .getByRole('dialog', { name: 'Penalty' })
    .getByRole('button', { name: 'Save penalty' })
    .click();
  await page.clock.fastForward('05:00:00');

  await page.goto(`/events/${eventId}/match/summary`);
  await expect(page.getByText('Full time not recorded')).toBeVisible();
  await expect(page.getByText("Full time wasn't tapped")).toBeVisible();
  await expect(
    page.getByRole('region', { name: 'Minutes played' }).getByText("70'").first(),
  ).toBeVisible();
  await expect(
    page.getByRole('region', { name: 'Minutes played' }).getByText(/\d{3,}'/),
  ).toHaveCount(0);

  await page.goto(`/events/${eventId}/match`);
  await page.getByRole('button', { name: 'Full time' }).click();
  const fix = page.getByRole('dialog', { name: /Edit full time/i });
  await expect(fix).toContainText('Set the time it really ended');
  await fix.getByLabel('Game time').fill('81:30');
  await fix.getByRole('button', { name: 'Save changes' }).click();
  await expect(fix).toBeHidden(); // it closes once the entry is stored
  await page.goto(`/events/${eventId}/match/summary`);
  await expect(page.getByRole('region', { name: 'Final score' })).toContainText('Full time');
  await expect(
    page.getByRole('region', { name: 'Minutes played' }).getByText("82'").first(),
  ).toBeVisible();
});

test('a phone that will not share the file can still save it', async ({ page, team }) => {
  const { eventId } = await setup(team);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'canShare', { value: () => true });
    Object.defineProperty(navigator, 'share', {
      value: () => Promise.reject(new DOMException('No', 'NotAllowedError')),
    });
    const real = window.matchMedia.bind(window);
    window.matchMedia = (q) => (q === '(pointer: coarse)' ? real('all') : real(q));
  });
  await openRecorder(page, team, eventId);
  await page.getByRole('button', { name: 'Kick off' }).click();
  await expect(page.getByText('Running', { exact: true })).toBeVisible();
  await page.goto(`/events/${eventId}/match/summary`);
  await page.getByRole('button', { name: 'Match log and times (CSV)' }).click();
  const ready = page.getByRole('dialog', { name: 'Match report' });
  for (const name of ['Share', 'Save to this device']) {
    const file = page.waitForEvent('download');
    await ready.getByRole('button', { name, exact: true }).click();
    expect((await file).suggestedFilename()).toMatch(/match-log\.csv$/);
  }
});

test.describe('when saving goes wrong', () => {
  test.use({ serviceWorkers: 'block' });

  test('a server that refuses or fails is retried, and never called synced', async ({
    page,
    team,
  }) => {
    const { eventId } = await setup(team);
    const path = `/teams/${team.teamId}/events/${eventId}/match`;
    let answer: number | null = 400;
    await page.route(`**${path}`, (r) =>
      answer && r.request().method() === 'POST'
        ? r.fulfill({ status: answer, json: { error: { code: 'internal', message: 'No' } } })
        : r.fallback(),
    );
    await page.clock.install();
    await openRecorder(page, team, eventId);
    await page.getByRole('button', { name: 'Kick off' }).click();
    await expect(page.getByText(/^Match log didn't save/)).toBeVisible();
    await expect(page.getByText('Saving 1…')).toBeVisible();
    await page.clock.runFor(12_000);
    await expect(page.getByText('1 not sent yet. Saved here, still trying')).toBeVisible();

    answer = 503;
    await page.clock.runFor(25_000);
    await page.getByRole('button', { name: 'Half time' }).click();
    await page.getByRole('button', { name: 'Start 2nd half' }).click();
    await page.getByRole('button', { name: 'Full time' }).click();
    await expect(page.getByText('4 entries only on this device.')).toBeVisible();
    await expect(page.getByText('All synced')).toHaveCount(0);

    answer = null;
    for (let i = 0; i < 8 && !(await page.getByText('All synced').isVisible()); i++)
      await page.clock.runFor(60_000);
    await expect(page.getByText('All synced')).toBeVisible();
    await expect(page.getByText(/only on this device/)).toHaveCount(0);
    const log = await team.post(path, undefined, 'GET');
    expect((log as { events: unknown[] }).events).toHaveLength(4);
  });

  test('a device that can not store the log says so, and still sends it', async ({
    page,
    team,
  }) => {
    const { eventId } = await setup(team);
    await page.addInitScript(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...a: Parameters<typeof put>) {
        if (this.name === 'match') throw new DOMException('Full', 'QuotaExceededError');
        return put.apply(this, a);
      };
    });
    await openTeam(page, team.teamId, `/events/${eventId}/match`);
    await page.getByRole('button', { name: 'Kick off' }).click();
    await expect(page.getByText('Not saved on this device. Keep the app open')).toBeVisible();
    await expect
      .poll(async () => {
        const log = await team.post(
          `/teams/${team.teamId}/events/${eventId}/match`,
          undefined,
          'GET',
        );
        return (log as { events: unknown[] }).events.length;
      })
      .toBe(1);
  });

  test('what was sent still counts as sent when the server can not be reached', async ({
    page,
    team,
  }) => {
    const { eventId } = await setup(team);
    await openRecorder(page, team, eventId);
    await page.getByRole('button', { name: 'Kick off' }).click();
    await page.getByRole('button', { name: 'Half time' }).click();
    await expect(page.getByText('All synced')).toBeVisible();
    await page.route(`**/events/${eventId}/match`, (r) =>
      r.request().resourceType() === 'fetch' ? r.abort() : r.fallback(),
    );
    await page.goto(`/events/${eventId}/match/summary`);
    await expect(page.getByText('This is the copy on this device.')).toBeVisible();
    await expect(page.getByText(/only on this device/)).toHaveCount(0);
  });

  test('a report made without the server says so, and one made with it does not', async ({
    page,
    team,
  }) => {
    const { eventId } = await setup(team);
    await openRecorder(page, team, eventId);
    await page.getByRole('button', { name: 'Kick off' }).click();
    await expect(page.getByText('Running', { exact: true })).toBeVisible();
    await expect(page.getByText('All synced')).toBeVisible();
    let down = true;
    await page.route(`**/events/${eventId}/match`, (r) =>
      down && r.request().resourceType() === 'fetch' ? r.abort() : r.fallback(),
    );
    await page.goto(`/events/${eventId}/match/summary`);
    await expect(page.getByText('This is the copy on this device.')).toBeVisible();
    const csv = async () => {
      const file = page.waitForEvent('download');
      await page.getByRole('button', { name: 'Match log and times (CSV)' }).click();
      return readFile(await (await file).path(), 'utf8');
    };
    expect(await csv()).toContain('without reaching the server');

    // Another phone records something. This one gets it as soon as the signal is back.
    await team.post(`/teams/${team.teamId}/events/${eventId}/match`, {
      events: [
        {
          id: uuid(),
          seq: 9,
          payload: { kind: 'score', team: 'them', type: 'try' },
          gameMs: 1000,
          wallAt: Date.now(),
        },
      ],
    });
    down = false;
    await page.evaluate(() => dispatchEvent(new Event('online')));
    await expect(page.getByText('This is the copy on this device.')).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Final score' })).toContainText('5');
    const full = await csv();
    expect(full).toContain('Harlow');
    expect(full).not.toContain('Note');
  });

  test('a match log the device will not give up is not taken for a new match', async ({
    page,
    team,
    axe,
  }) => {
    const { eventId } = await setup(team);
    await openRecorder(page, team, eventId);
    await page.getByRole('button', { name: 'Kick off' }).click();
    await expect(page.getByText('Running', { exact: true })).toBeVisible();
    await expect(page.getByText('All synced')).toBeVisible();
    await page.route(`**/events/${eventId}/match`, (r) =>
      r.request().resourceType() === 'fetch' ? r.abort() : r.fallback(),
    );
    await page.addInitScript(() => {
      const w = window as unknown as { broken: boolean };
      w.broken = true;
      const get = IDBObjectStore.prototype.get;
      IDBObjectStore.prototype.get = function (...a: Parameters<typeof get>) {
        if (this.name === 'match' && w.broken) throw new DOMException('Lost', 'UnknownError');
        return get.apply(this, a);
      };
    });
    await page.reload();
    const warning = page.getByRole('alert').filter({ hasText: "Can't read the match log" });
    await expect(warning).toBeVisible();
    const kickOff = page.getByRole('button', { name: 'Kick off' });
    await expect(kickOff).toHaveAttribute('aria-busy', 'true');
    await axe(page);
    // The server having nothing doesn't settle it: this may never have been sent.
    await page.unroute(`**/events/${eventId}/match`);
    await page.route(`**/events/${eventId}/match`, (r) =>
      r.request().resourceType() !== 'fetch'
        ? r.fallback()
        : r.request().method() === 'GET'
          ? r.fulfill({ json: { events: [] } })
          : r.abort(),
    );
    await page.evaluate(() => dispatchEvent(new Event('online')));
    await expect(warning).toContainText('never sent may be missing');
    await expect(kickOff).toHaveAttribute('aria-busy', 'true');
    // A coach who knows can still go ahead; or the device comes round.
    await warning.getByRole('button', { name: 'Start anyway' }).click();
    await expect(kickOff).toBeEnabled();
    await page.evaluate(() => ((window as unknown as { broken: boolean }).broken = false));
    await warning.getByRole('button', { name: 'Try again' }).click();
    await expect(warning).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Half time' })).toBeVisible();
  });

  test('an entry that only made it into the queue is still there after a reload', async ({
    page,
    team,
  }) => {
    const { eventId } = await setup(team);
    await openRecorder(page, team, eventId);
    await page.route(`**/events/${eventId}/match`, (r) =>
      r.request().resourceType() === 'fetch' ? r.abort() : r.fallback(),
    );
    await page.getByRole('button', { name: 'Kick off' }).click();
    await expect(page.getByText('Running', { exact: true })).toBeVisible();
    await expect(page.getByText(/^Saving 1|^1 not sent/)).toBeVisible();
    await page.evaluate(
      (id) =>
        new Promise<void>((resolve) => {
          const open = indexedDB.open('phaseplay');
          open.onsuccess = () => {
            const tx = open.result.transaction('match', 'readwrite');
            tx.objectStore('match').delete(id);
            tx.oncomplete = () => resolve();
          };
        }),
      eventId,
    );
    await page.reload();
    await expect(page.getByText('Running', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Half time' })).toBeVisible();
  });

  test('two tabs on one phone, offline, keep what both recorded', async ({
    page,
    context,
    team,
  }) => {
    const { eventId } = await setup(team);
    const other = await context.newPage();
    await openRecorder(page, team, eventId);
    await page.getByRole('button', { name: 'Kick off' }).click();
    await expect(page.getByText('All synced')).toBeVisible();
    await openRecorder(other, team, eventId);
    await expect(other.getByText('Running', { exact: true })).toBeVisible();
    await context.setOffline(true);
    for (const p of [page, other, page]) {
      await action(p, 'Tallies').click();
      const t = p.getByRole('dialog', { name: 'Tallies' });
      await t.getByRole('button', { name: /^Scrum won, our put-in/ }).click();
      await p.keyboard.press('Escape');
      await expect(t).toBeHidden();
    }
    const kept = await page.evaluate(
      (id) =>
        new Promise<number>((resolve) => {
          const open = indexedDB.open('phaseplay');
          open.onsuccess = () => {
            const get = open.result.transaction('match').objectStore('match').get(id);
            get.onsuccess = () => resolve(get.result.events.length);
          };
        }),
      eventId,
    );
    expect(kept).toBe(4);
  });
});

test('summary shows the score, chart and minutes, and is accessible', async ({
  page,
  team,
  axe,
}) => {
  const { eventId, members } = await setup(team);
  const t0 = Date.now() - 100 * 60e3;
  let seq = 0;
  const ev = (min: number, payload: object, wall = 0) => ({
    id: uuid(),
    seq: seq++,
    payload,
    gameMs: min * 60e3,
    wallAt: t0 + min * 60e3 + wall,
  });
  await team.post(`/teams/${team.teamId}/events/${eventId}/match`, {
    events: [
      ev(0, { kind: 'period_start', period: 1 }),
      ev(6, { kind: 'score', team: 'us', type: 'try', playerId: members[13]!.id }),
      ev(7, { kind: 'score', team: 'us', type: 'conversion', playerId: members[9]!.id }),
      ev(14, { kind: 'penalty', side: 'against', offence: 'ruck', zone: { x: 0.36, y: 0.5 } }),
      ev(18, { kind: 'score', team: 'them', type: 'penalty_goal' }),
      ev(23, { kind: 'time_off', reason: 'injury' }),
      ev(23, { kind: 'time_on' }, 120e3),
      ev(31, { kind: 'card', team: 'them', colour: 'yellow' }, 120e3),
      ev(40, { kind: 'period_end', period: 1 }, 120e3),
      ev(40, { kind: 'period_start', period: 2 }, 900e3),
      ev(
        52,
        { kind: 'sub', team: 'us', offId: members[0]!.id, onId: members[15]!.id, type: 'tactical' },
        900e3,
      ),
      ev(80, { kind: 'period_end', period: 2 }, 900e3),
    ],
  });
  await openTeam(page, team.teamId, `/events/${eventId}/match/summary`);
  const score = page.getByRole('region', { name: 'Final score' });
  await expect(score).toContainText('7');
  await expect(score).toContainText('Win');
  await expect(page.getByRole('img', { name: /Score progression/ })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Minutes played' })).toContainText('Alex Test');
  await expect(page.getByRole('region', { name: 'Stoppages' })).toContainText('Injury stoppage');
  await expect(page.getByRole('button', { name: 'Share match report' })).toBeVisible();
  await axe(page);

  // A player can read the summary but is sent away from the recorder.
  const player = await team.join('player', 'Jess Player');
  await openTeam(player.page, team.teamId, `/events/${eventId}/match`);
  await expect(player.page).toHaveURL(/\/match\/summary/);
});

test('tournament day shows each game and minutes across the day', async ({ page, team, axe }) => {
  const { eventId } = await setup(team, 'tournament');
  await openRecorder(page, team, eventId);
  await page.getByRole('button', { name: 'Kick off' }).click();
  await action(page, 'Score').click();
  await page.getByRole('dialog', { name: 'Score' }).getByRole('button', { name: /^Try/ }).click();
  await page
    .getByRole('dialog', { name: 'Try: who?' })
    .getByRole('button', { name: 'Save without a name' })
    .click();
  await page
    .getByRole('dialog', { name: 'Conversion?' })
    .getByRole('button', { name: 'Not yet' })
    .click();
  await page.getByRole('button', { name: 'Half time' }).click();
  await page.getByRole('button', { name: 'Start 2nd half' }).click();
  await page.getByRole('button', { name: 'Full time' }).click();
  await page.getByRole('button', { name: 'Kick off game 2' }).click();
  await expect(page.getByRole('heading', { name: 'Game 2 · 1st half' })).toBeVisible();
  await expect(page.getByText('TRFC 0, Harlow 0.')).toBeVisible();

  await page.getByRole('link', { name: 'Tournament day' }).click();
  await expect(page.getByRole('heading', { name: 'Summer 7s' })).toBeVisible();
  await expect(page.getByRole('link', { name: /Game 1/ })).toContainText('Won');
  await expect(page.getByRole('link', { name: /Game 2/ })).toContainText('Live');
  await expect(page.getByRole('table')).toContainText('Alex Test');
  await axe(page);
});
