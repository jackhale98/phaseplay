import { test, expect, openTeam, type TeamFixture } from '../fixtures';
import type { Page } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

/** Go from one member's page straight to another's (same route, so no full page load). */
async function jumpTo(page: Page, team: TeamFixture, memberId: string, name: string) {
  await page.evaluate(
    ([href]) => {
      const a = Object.assign(document.createElement('a'), { href });
      document.body.append(a);
      a.click();
      a.remove();
    },
    [`/squad/${memberId}?team=${team.teamId}`],
  );
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
}

test("a device link stays on the page of the member it's for", async ({ page, team }) => {
  const a = await team.join('player', 'Aaron Able', [9]);
  const b = await team.join('player', 'Boris Best', [1]);
  await openTeam(page, team.teamId, `/squad/${a.memberId}`);
  await page.getByRole('button', { name: 'Create device link' }).click();
  await expect(page.getByRole('button', { name: 'Copy link' })).toBeVisible();

  await jumpTo(page, team, b.memberId, 'Boris Best');
  await expect(page.getByRole('button', { name: 'Create device link' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Copy link' })).toHaveCount(0);
});

test('a device link that arrives after moving on is not shown on the next member', async ({
  page,
  team,
}) => {
  const a = await team.join('player', 'Aaron Able', [9]);
  const b = await team.join('player', 'Boris Best', [1]);
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  await page.route('**/relink', async (r) => {
    await held;
    await r.continue();
  });
  await openTeam(page, team.teamId, `/squad/${a.memberId}`);
  await page.getByRole('button', { name: 'Create device link' }).click();
  await jumpTo(page, team, b.memberId, 'Boris Best');
  const made = page.waitForResponse((r) => r.url().endsWith('/relink'));
  release();
  expect((await made).status()).toBe(201);
  await expect(page.getByRole('button', { name: 'Create device link' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Copy link' })).toHaveCount(0);
});

test("unsaved shirt and positions don't carry over to the next member", async ({ page, team }) => {
  const a = await team.join('player', 'Aaron Able', [9]);
  const b = await team.join('player', 'Boris Best', [1]);
  await openTeam(page, team.teamId, `/squad/${a.memberId}`);
  await page.getByLabel('Usual shirt number').fill('77');
  await expect(page.getByRole('button', { name: 'Save' })).toBeEnabled();

  await jumpTo(page, team, b.memberId, 'Boris Best');
  await expect(page.getByLabel('Usual shirt number')).toHaveValue('');
  await expect(page.getByRole('button', { name: 'Save' })).toBeDisabled();
  await expect(page.getByText('Primary: Loosehead prop')).toBeVisible();

  // Saving here changes only this member, with their own positions.
  await page.getByLabel('Usual shirt number').fill('3');
  const saved = page.waitForResponse(
    (r) => r.url().includes(`/members/${b.memberId}`) && r.request().method() === 'PATCH',
  );
  await page.getByRole('button', { name: 'Save' }).click();
  expect((await saved).request().postDataJSON()).toEqual({ positions: [1], jersey: 3 });
});
