/** Loading screens say what is loading, and are as accessible as the pages they stand in for. */
import { test, expect } from '../fixtures';

// The routes below hold answers back; a service worker would answer around them.
test.use({ serviceWorkers: 'block' });

const SCREENS = [
  { name: 'a play', list: '/playbook', link: '/plays/', edit: '', says: 'Loading play' },
  {
    name: 'a drill',
    list: '/playbook?tab=drills',
    link: '/drills/',
    edit: '',
    says: 'Loading drill',
  },
  {
    name: 'the play editor',
    list: '/playbook',
    link: '/plays/',
    edit: '/edit',
    says: 'Opening the editor',
  },
  {
    name: 'the drill editor',
    list: '/playbook?tab=drills',
    link: '/drills/',
    edit: '/edit',
    says: 'Opening the editor',
  },
];

for (const s of SCREENS) {
  test(`${s.name} is accessible while it loads`, async ({ page, axe }) => {
    await page.goto('/signin');
    await page.getByRole('button', { name: /Alex Morgan/ }).click();
    await expect(page).toHaveURL(/\/home/);
    await page.goto(s.list);
    const href = await page.locator(`main a[href^="${s.link}"]`).first().getAttribute('href');
    // Hold the answer back so the loading screen stays up while it's checked.
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    await page.route(`**/api/v1/**${href}*`, async (r) => {
      await held;
      await r.continue();
    });
    await page.goto(href + s.edit);
    const loading = page.getByRole('status').filter({ hasText: s.says });
    await expect(loading).toBeAttached();
    await axe(page);
    await expect(loading).toBeAttached();
    release();
    await expect(loading).toHaveCount(0);
  });
}

test('an invite is accessible while it loads', async ({ page, axe }) => {
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  await page.route('**/api/v1/invites/preview', async (r) => {
    await held;
    await r.continue();
  });
  await page.goto('/join#not-a-real-token');
  const loading = page.getByRole('status').filter({ hasText: 'Loading invite' });
  await expect(loading).toBeAttached();
  await axe(page);
  await expect(loading).toBeAttached();
  release();
  await expect(page.getByRole('heading', { name: 'Invite unavailable' })).toBeVisible();
});
