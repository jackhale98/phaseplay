// The first visit's service-worker takeover reloads the page once; it could swallow a click here.
import { test, expect } from '../fixtures';

test.use({ serviceWorkers: 'block' });

test('anyone can explore the demo team from the landing page without an account', async ({
  page,
  axe,
}) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Explore the demo' }).first().click();
  await expect(page).toHaveURL(/\/home/);
  await expect(page.getByRole('complementary', { name: 'Demo' })).toContainText(
    "You're exploring the demo team",
  );
  await expect(page.getByRole('main').getByText('Phaseplay RFC').first()).toBeVisible();
  await axe(page);

  // Changes apply on this device only; the server never receives them.
  const writes: string[] = [];
  page.on(
    'request',
    (r) => r.method() !== 'GET' && r.url().includes('/rsvps/') && writes.push(r.url()),
  );
  const group = page.getByRole('group', { name: 'Are you in?' }).first();
  const maybe = group.getByRole('button', { name: 'Maybe' });
  await maybe.click();
  await expect(maybe).toHaveAttribute('aria-pressed', 'true');
  await expect(
    page.getByRole('status').getByText('changes stay on this device', { exact: false }),
  ).toBeVisible();
  expect(writes).toEqual([]);

  // Leaving the demo goes to sign-up with nothing left behind.
  await page.getByRole('button', { name: 'Create your team' }).click();
  await expect(page).toHaveURL(/\/signup/);
  const me = await page.request.get('/api/v1/me');
  expect(me.status()).toBe(401);
});

test('the sign-in page offers the demo too', async ({ page }) => {
  await page.goto('/signin');
  await page.getByRole('link', { name: 'Explore the demo team' }).click();
  await expect(page).toHaveURL(/\/home/);
  await expect(page.getByRole('complementary', { name: 'Demo' })).toBeVisible();
});

test('phaseplay.app/demo is a shareable link straight into the demo', async ({ page }) => {
  await page.goto('/demo');
  await expect(page).toHaveURL(/\/home/);
  await expect(page.getByRole('complementary', { name: 'Demo' })).toBeVisible();
});

test('a match recorded in the demo is all there in its report', async ({ page }) => {
  await page.goto('/demo');
  await expect(page).toHaveURL(/\/home/);
  // The demo's next league match (fixed ids, apps/api/src/seed/demo.ts).
  const match = '/events/e0000000-0000-7000-8000-000000000068/match';
  await page.goto(match);
  await page.getByRole('button', { name: 'Kick off' }).click();
  await expect(page.getByText('Running', { exact: true })).toBeVisible();
  await page
    .getByRole('group', { name: 'Record' })
    .getByRole('button', { name: 'Penalty', exact: true })
    .click();
  const pen = page.getByRole('dialog', { name: 'Penalty' });
  await pen.getByRole('button', { name: 'Our half, left' }).click();
  await pen.getByRole('button', { name: 'Save penalty' }).click();
  await expect(pen).toBeHidden();
  await page.goto(`${match}/summary`);
  const where = page.getByRole('region', { name: 'Where the penalties were' });
  await expect(where.getByRole('img', { name: /^1 penalties plotted/ })).toBeVisible();
});
