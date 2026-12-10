import type { BrowserContext, Page } from '@playwright/test';
import { test, expect, openTeam, uuid } from '../fixtures';

/** The programme look: a per-device preview switch on More (docs/design.md §Looks). */
const DAY = 86400e3;

test.beforeEach(async ({ context }) => {
  await context.route('**/service-worker.js', (r) => r.abort());
});

test('owners can switch this device to the new look; it sticks and changes nothing else', async ({
  page,
  team,
  axe,
}) => {
  // Walks every redesigned screen with axe in each; triple the default timeout.
  test.slow();
  const practice = uuid();
  const match = uuid();
  await team.post('/teams/:teamId/events', {
    id: practice,
    type: 'training',
    title: 'Contact & lineouts',
    startsAt: Date.now() + 2 * DAY,
    locationName: 'Club pitch',
  });
  await team.post('/teams/:teamId/events', {
    id: match,
    type: 'match',
    format: '15s',
    title: 'League',
    opponent: 'Harlequins',
    startsAt: Date.now() + 4 * DAY,
    locationName: 'Riverside Park',
  });

  // Already answered, so the practice isn't in "Waiting for your reply" (it goes in the strip).
  await team.post(
    `/teams/:teamId/events/${practice}/rsvps/${team.owner.memberId}`,
    { status: 'yes', note: null },
    'PUT',
  );

  // Current look: the soonest event (the practice) leads Home.
  await openTeam(page, team.teamId, '/home');
  const nextUp = page.getByRole('region', { name: 'Next up' });
  await expect(nextUp).toContainText('Contact & lineouts');
  await expect(page.locator('html')).not.toHaveAttribute('data-look', /./);

  await openTeam(page, team.teamId, '/more');
  await page.getByRole('radiogroup', { name: 'Look' }).getByRole('radio', { name: 'New' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-look', 'programme');

  // New look: in match week the game takes the top spot, with the practice in the strip below.
  await openTeam(page, team.teamId, '/home');
  const band = page.getByRole('region', { name: /Harlequins/ });
  await expect(band.getByRole('heading', { level: 2 })).toContainText('Harlequins');
  await expect(band.getByRole('group', { name: 'Are you in?' })).toBeVisible();
  await expect(page.getByRole('link', { name: /Next practice.*Contact & lineouts/ })).toBeVisible();
  await band.getByRole('button', { name: 'In' }).click();
  await expect(band.getByRole('button', { name: 'In' })).toHaveAttribute('aria-pressed', 'true');
  await axe(page);

  // Applied before first paint on reload, and in dark mode too.
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-look', 'programme');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(band).toBeVisible();
  await axe(page);
  await page.emulateMedia({ colorScheme: 'light' });

  await openTeam(page, team.teamId, `/events/${match}`);
  await expect(page.getByRole('heading', { level: 1, name: /Harlequins/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: "Who's in?" })).toBeVisible();
  await axe(page);

  // Schedule: the agenda keeps its links and answers; the month grid on a laptop.
  await openTeam(page, team.teamId, '/schedule');
  await expect(page.getByRole('link', { name: /Harlequins/ })).toBeVisible();
  await expect(page.getByRole('link', { name: /Contact & lineouts/ })).toBeVisible();
  await expect(page.getByRole('radiogroup', { name: 'When' })).toBeVisible();
  await axe(page);
  await page.emulateMedia({ colorScheme: 'dark' });
  await axe(page);
  await page.emulateMedia({ colorScheme: 'light' });
  if (test.info().project.name.startsWith('desktop')) {
    await openTeam(page, team.teamId, '/schedule?view=month');
    await expect(page.getByRole('table')).toBeVisible();
    await axe(page);
  }

  // Squad and a profile: ruled team list and sections, square number tiles.
  await openTeam(page, team.teamId, '/squad');
  await expect(page.getByRole('heading', { name: 'Coaches & staff' })).toBeVisible();
  await axe(page);
  await page.emulateMedia({ colorScheme: 'dark' });
  await axe(page);
  await page.emulateMedia({ colorScheme: 'light' });
  await page.getByRole('link', { name: /\(you\)/ }).click();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await axe(page);

  // Team sheet (pitch and list), match mode and the summary.
  await openTeam(page, team.teamId, `/events/${match}/sheet`);
  await expect(page.getByRole('region', { name: 'Starting XV' })).toBeVisible();
  await axe(page);
  await page.getByRole('radio', { name: 'List' }).click();
  await expect(page.getByRole('heading', { name: 'Starting XV' })).toBeVisible();
  await axe(page);
  await openTeam(page, team.teamId, `/events/${match}/match`);
  await expect(page.getByRole('timer')).toBeVisible();
  await axe(page);
  await page.emulateMedia({ colorScheme: 'dark' });
  await axe(page);
  await page.emulateMedia({ colorScheme: 'light' });
  await openTeam(page, team.teamId, `/events/${match}/match/summary`);
  await expect(page.getByRole('region', { name: 'Final score' })).toBeVisible();
  await axe(page);

  // Back to the current look.
  await openTeam(page, team.teamId, '/more');
  await page
    .getByRole('radiogroup', { name: 'Look' })
    .getByRole('radio', { name: 'Current' })
    .click();
  await expect(page.locator('html')).not.toHaveAttribute('data-look', /./);
  await openTeam(page, team.teamId, '/home');
  await expect(page.getByRole('region', { name: 'Next up' })).toContainText('Contact & lineouts');
});

test('players only see the switch with the preview link, and it only changes their device', async ({
  team,
}) => {
  const pat = await team.join('player', 'Pat Player', [10]);
  await openTeam(pat.page, team.teamId, '/more');
  await expect(pat.page.getByRole('heading', { name: 'More', level: 1 })).toBeVisible();
  await expect(pat.page.getByRole('radiogroup', { name: 'Look' })).toHaveCount(0);

  await openTeam(pat.page, team.teamId, '/more?preview=look');
  await pat.page
    .getByRole('radiogroup', { name: 'Look' })
    .getByRole('radio', { name: 'New' })
    .click();
  await expect(pat.page.locator('html')).toHaveAttribute('data-look', 'programme');

  // The owner's device is untouched.
  await openTeam(team.owner.page, team.teamId, '/more');
  await expect(team.owner.page.locator('html')).not.toHaveAttribute('data-look', /./);
});

/** The demo coach with the new look on this device. */
async function asAlexInNewLook(page: Page, context: BrowserContext) {
  await context.addInitScript(() => localStorage.setItem('pp:look', 'programme'));
  await page.goto('/signin');
  await page.getByRole('button', { name: /Alex Morgan/ }).click();
  await expect(page).toHaveURL(/\/home/);
  await expect(page.locator('html')).toHaveAttribute('data-look', 'programme');
}

// One test per page, so each stays well inside the timeout on slower runners.
const PAGES: [string, RegExp][] = [
  ['/playbook', /Playbook/],
  ['/practice', /Practice/],
  ['/kit', /Kit/],
  ['/stats', /Season stats/],
  ['/more', /More/],
  ['/settings/team', /Team settings/],
  ['/settings/account', /Account/],
  ['/settings/notifications', /Notifications/],
  ['/settings/roles', /Roles and permissions/],
  ['/settings/calendar', /Team calendar/],
  ['/settings/audit', /Audit log/],
];
for (const [path, h1] of PAGES) {
  test(`${path} in the new look is accessible in light and dark`, async ({
    page,
    context,
    axe,
  }) => {
    await asAlexInNewLook(page, context);
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1, name: h1 })).toBeVisible();
    await axe(page);
    await page.emulateMedia({ colorScheme: 'dark' });
    await axe(page);
  });
}

test('a play in the new look is accessible', async ({ page, context, axe }) => {
  await asAlexInNewLook(page, context);
  await page.goto('/playbook');
  await page.locator('main a[href^="/plays/"]').first().click();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await axe(page);
});
