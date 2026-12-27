/**
 * Two people changing the same thing at once: nobody's work is overwritten without a choice, and
 * nothing goes out that its author hasn't seen.
 */
import { test, expect, openTeam, uuid, type TeamFixture } from '../fixtures';
import type { Page } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

const DAY = 86400e3;
const sync = (team: TeamFixture) =>
  team.post(`/teams/${team.teamId}/sync?since=0`, undefined, 'GET');

/** Bring the other coach's change onto this device, as coming back to the tab would. */
async function resync(page: Page) {
  const done = page.waitForResponse((r) => r.url().includes('/sync?') && r.ok());
  await page.evaluate(() => dispatchEvent(new Event('focus')));
  await done;
}

async function play(team: TeamFixture) {
  const id = uuid();
  const data = (x: number) => ({
    v: 1,
    id,
    mode: 'play',
    title: 'Dummy loop',
    format: '15s',
    view: 'lineout',
    entities: [
      { id: 'a10', kind: 'attack', number: 10 },
      { id: 'd10', kind: 'defence', number: 10 },
      { id: 'ball', kind: 'ball' },
    ],
    frames: [
      {
        id: 'f0',
        durationMs: 0,
        pos: { a10: { x, y: 49 }, d10: { x: 20, y: 30 }, ball: { x, y: 49 } },
        moves: {},
        ball: { holder: 'a10' },
      },
    ],
    annotations: [],
  });
  const fields = { category: 'strike', tags: [], format: '15s', visibility: 'coaches' };
  await team.post(`/teams/${team.teamId}/plays`, {
    ...fields,
    id,
    title: 'Dummy loop',
    description: null,
    data: data(20),
  });
  return { id, theirs: (x: number) => ({ data: data(x), title: 'Dummy loop' }) };
}
/** Where the server has the 10 (which way an arrow key moves them depends on the layout). */
const at = async (team: TeamFixture, id: string): Promise<{ x: number; y: number }> =>
  (await team.post(`/teams/${team.teamId}/plays/${id}`, undefined, 'GET')).play.data.frames[0].pos
    .a10;
const THEIRS = { x: 12, y: 49 };

async function openEditor(page: Page, team: TeamFixture, id: string) {
  await openTeam(page, team.teamId, `/plays/${id}/edit`);
  await expect(page.locator('[data-token="a10"][data-x]')).toBeAttached();
}
/** Move the 10 a metre with the keyboard: a real edit without depending on canvas geometry. */
async function nudge(page: Page) {
  await page.locator('[data-token="a10"]').focus();
  await page.keyboard.press('ArrowRight');
}
const conflictBar = (page: Page) => page.getByText('Someone else saved changes too.');

test("the designer never writes over another coach's save", async ({ page, team }) => {
  const p = await play(team);
  await openEditor(page, team, p.id);
  // The other coach saves, and it reaches this device, before anything is edited here.
  await team.post(`/teams/${team.teamId}/plays/${p.id}`, p.theirs(THEIRS.x), 'PATCH');
  await resync(page);
  await nudge(page);
  await expect(conflictBar(page)).toBeVisible({ timeout: 10_000 });
  expect(await at(team, p.id)).toEqual(THEIRS);

  // Leaving without choosing loses nothing: the choice is there on the way back in.
  await page.reload();
  await expect(conflictBar(page)).toBeVisible({ timeout: 10_000 });
  expect(await at(team, p.id)).toEqual(THEIRS);
  await page.getByRole('button', { name: 'Keep mine' }).click();
  await expect.poll(async () => (await at(team, p.id)).x).toBeGreaterThanOrEqual(20);

  // Settled for good: reopening asks nothing, and the next edit simply saves.
  await expect(page.getByText('All changes saved')).toBeAttached();
  await page.reload();
  const mine = await at(team, p.id);
  expect(mine).not.toEqual({ x: 20, y: 49 }); // the edit, not the play as it was opened
  await expect(page.locator('[data-token="a10"][data-x]')).toBeAttached();
  await nudge(page);
  await expect.poll(() => at(team, p.id)).not.toEqual(mine);
  await expect(conflictBar(page)).toHaveCount(0);
});

test('"Take theirs" in the designer sticks', async ({ page, team }) => {
  const p = await play(team);
  await openEditor(page, team, p.id);
  await team.post(`/teams/${team.teamId}/plays/${p.id}`, p.theirs(THEIRS.x), 'PATCH');
  await resync(page);
  await nudge(page);
  await page.getByRole('button', { name: 'Take theirs' }).click({ timeout: 10_000 });
  await expect(conflictBar(page)).toHaveCount(0);
  await page.reload();
  await expect(page.locator('[data-token="a10"][data-x]')).toBeAttached();
  await expect(conflictBar(page)).toHaveCount(0);
  expect(await at(team, p.id)).toEqual(THEIRS);
});

test('"Take theirs" on a drill nobody else has drawn lets the next drawing save', async ({
  page,
  team,
}) => {
  const id = uuid();
  const url = `/teams/${team.teamId}/drills/${id}`;
  await team.post(`/teams/${team.teamId}/drills`, {
    id,
    title: 'Corner ball',
    category: 'handling',
    contactLevel: 'none',
    intensity: 2,
    playersMin: 4,
    playersMax: 12,
    area: { w: 20, h: 20 },
    equipment: {},
    defaultDurationMin: 10,
    description: '',
    coachingPoints: [],
    setup: '',
    variations: [],
    diagram: null,
    visibility: 'coaches',
    parentId: null,
  });
  const players = page.locator('[data-token^="pA"]');
  const addPlayers = async (n: number) => {
    await page.getByRole('button', { name: 'Add players' }).click();
    const add = page.getByRole('dialog', { name: 'Add players' });
    await add.getByLabel('How many').fill(String(n));
    await add.getByRole('button', { name: `Add ${n}` }).click();
    await expect(players).toHaveCount(n);
  };
  await openTeam(page, team.teamId, `/drills/${id}/edit`);
  await expect(page.getByRole('button', { name: 'Add players' })).toBeVisible();
  // The other coach only changes the details; this one draws.
  await team.post(url, { title: 'Corner ball 4v2' }, 'PATCH');
  await resync(page);
  await addPlayers(4);
  await page.getByRole('button', { name: 'Take theirs' }).click({ timeout: 10_000 });
  await expect(conflictBar(page)).toHaveCount(0);
  await expect(players).toHaveCount(0);
  await addPlayers(3);
  await expect
    .poll(
      async () => {
        const d = (await team.post(url, undefined, 'GET')).drill;
        const drawn = d.diagram?.entities.filter((e: { id: string }) => e.id.startsWith('pA'));
        return `${d.title}: ${drawn?.length ?? 0}`;
      },
      { timeout: 10_000 },
    )
    .toBe('Corner ball 4v2: 3');
  await expect(conflictBar(page)).toHaveCount(0);
});

test('editing an event keeps what someone else changed meanwhile', async ({ page, team, axe }) => {
  const id = uuid();
  const startsAt = (Math.floor(Date.now() / DAY) + 7) * DAY + 18 * 3600e3;
  const url = `/teams/${team.teamId}/events/${id}`;
  await team.post(`/teams/${team.teamId}/events`, {
    id,
    type: 'social',
    title: 'Quiz night',
    startsAt,
    locationName: 'Clubhouse',
  });
  const event = async () =>
    (await sync(team)).events.find((e: { id: string }) => e.id === id) as Record<string, unknown>;

  await openTeam(page, team.teamId, `/events/${id}`);
  await page.getByRole('button', { name: 'Edit', exact: true }).first().click();
  const form = page.getByRole('dialog');
  await expect(form.getByLabel('Title')).toHaveValue('Quiz night');
  // Different things: both are kept.
  await team.post(url, { locationName: 'The Crown' }, 'PATCH');
  await resync(page);
  await form.getByLabel('Title').fill('Big quiz night');
  await form.getByRole('button', { name: 'Save changes' }).click();
  await expect(form).toBeHidden();
  await expect
    .poll(event)
    .toMatchObject({ title: 'Big quiz night', locationName: 'The Crown', startsAt });

  // The same thing: say so, and save only when asked again.
  await page.getByRole('button', { name: 'Edit', exact: true }).first().click();
  await expect(form.getByLabel('Title')).toHaveValue('Big quiz night');
  await team.post(url, { title: 'Pub quiz', locationName: 'The Swan' }, 'PATCH');
  await resync(page);
  await form.getByLabel('Title').fill('Quiz and curry');
  await form.getByRole('button', { name: 'Save changes' }).click();
  await expect(form.getByRole('alert')).toContainText('Someone else changed the name');
  await axe(page);
  expect((await event()).title).toBe('Pub quiz');
  // Agreeing to one thing doesn't cover another.
  await form.getByLabel('Location (optional)').fill('Town hall');
  await form.getByRole('button', { name: 'Save anyway' }).click();
  await expect(form.getByRole('alert')).toContainText('the location and the name');
  expect((await event()).locationName).toBe('The Swan');
  await form.getByRole('button', { name: 'Save anyway' }).click();
  await expect(form).toBeHidden();
  await expect.poll(async () => (await event()).title).toBe('Quiz and curry');
});

const slot = (page: Page, n: number, who: string) =>
  page.getByRole('button', { name: new RegExp(`^${n}, [^:]+: ${who}`) });

test("publishing doesn't send out a team another coach just changed", async ({ page, team }) => {
  const a = await team.join('player', 'Aaron Able', [9]);
  const b = await team.join('player', 'Boris Best', [1]);
  const eventId = uuid();
  await team.post(`/teams/${team.teamId}/events`, {
    id: eventId,
    type: 'match',
    format: '15s',
    title: 'v Rivals',
    opponent: 'Rivals',
    startsAt: Date.now() + 3 * DAY,
  });
  const sheetId = uuid();
  const put = (slots: Record<string, string>) =>
    team.post(
      `/teams/${team.teamId}/sheets/${sheetId}`,
      { eventId, format: '15s', replacements: 8, slots, captainId: null, viceId: null },
      'PUT',
    );
  await put({ '9': a.memberId });
  await openTeam(page, team.teamId, `/events/${eventId}/sheet`);
  await expect(slot(page, 9, 'Aaron Able')).toBeVisible();
  await put({ '1': b.memberId });

  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /Publish/ })
    .click();
  await expect(page.getByText(/Not published: another coach changed the team/)).toBeVisible();
  const sheet = async () => (await sync(team)).sheets[0];
  expect((await sheet()).publishedAt).toBeNull();

  // Their team is on screen now; publishing that is fine.
  await expect(slot(page, 1, 'Boris Best')).toBeVisible();
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /Publish/ })
    .click();
  await expect(page.getByText("Team's out.")).toBeVisible();
  expect((await sheet()).status).toBe('published');
});

test('a reply made on a dropped connection goes out by itself', async ({ page, team }) => {
  const eventId = uuid();
  await team.post(`/teams/${team.teamId}/events`, {
    id: eventId,
    type: 'social',
    title: 'Quiz night',
    startsAt: Date.now() + 3 * DAY,
  });
  await openTeam(page, team.teamId, `/events/${eventId}`);
  let tries = 0;
  await page.route('**/rsvps/**', (r) => (++tries === 1 ? r.abort() : r.continue()));
  await page
    .getByRole('button', { name: /^(Yes|In|Going)/ })
    .first()
    .click();
  await expect.poll(async () => (await sync(team)).rsvps.length, { timeout: 10_000 }).toBe(1);
  expect(tries).toBe(2);
});
