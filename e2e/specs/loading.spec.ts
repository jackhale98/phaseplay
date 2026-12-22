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
    // Hold the answer back so the loading screen stays up while it's checked. From before the
    // list opens, because browsing the list already fetches some of them.
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    await page.route(`**/api/v1/teams/*${s.link}*`, async (r) => {
      await held;
      await r.continue();
    });
    await page.goto(s.list);
    const href = await page.locator(`main a[href^="${s.link}"]`).first().getAttribute('href');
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
  await page.goto('/join#t=not-a-real-token-but-the-right-shape');
  const loading = page.getByRole('status').filter({ hasText: 'Loading invite' });
  await expect(loading).toBeAttached();
  await axe(page);
  await expect(loading).toBeAttached();
  release();
  await expect(page.getByRole('heading', { name: 'Invite unavailable' })).toBeVisible();
});
