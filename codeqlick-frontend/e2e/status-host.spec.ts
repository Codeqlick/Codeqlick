import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { adminHeaders, API_URL, AXE_TAGS, mailTo, runTag } from './helpers';

/*
 * The status host (status.localhost): the platform team's public status page on a host of its own.
 * Needs the platform team the E2E workflow seeds (CLOUD_PLATFORM_TEAM_ID on the API); without it
 * the spec skips locally and fails in CI.
 */
const TEAM = 'codeqlick-e2e';
const MONITOR = 'E2E status host';
const LABEL = 'E2E public service';
const TITLE = 'Codeqlick E2E status';

const mainUrl = (path = '', base = process.env.E2E_BASE_URL ?? 'http://localhost:3001') =>
  `${base}${path}`;
const statusUrl = (path = '') => mainUrl(path).replace('://', '://status.');

async function scan(page: Page) {
  await page.waitForLoadState('networkidle');
  // The tags of a11y.spec.ts, and no exceptions.
  let builder = new AxeBuilder({ page }).withTags(AXE_TAGS);
  // Next's dev indicator only exists in the dev server, never in the production build.
  if (!process.env.CI) builder = builder.exclude('nextjs-portal');
  const { violations } = await builder.analyze();
  const report = violations
    .map(
      (v) =>
        `${v.id} (${v.impact}): ${v.help}\n${v.nodes.map((n) => `    ${n.target.join(' ')}`).join('\n')}`,
    )
    .join('\n');
  expect(violations, `Accessibility violations on ${page.url()}:\n${report}`).toHaveLength(0);
}

test.describe('status host', () => {
  test.beforeAll(async ({ playwright }) => {
    const request = await playwright.request.newContext();
    const headers = adminHeaders();
    try {
      // The monitor is reused when a retry or a rerun finds it.
      const list = await request.get(`${API_URL}/cloud/teams/${TEAM}/monitors`, { headers });
      // Only a local stack may lack the platform team; in CI that is a failure, not a skip.
      if (!process.env.CI && (list.status() === 404 || list.status() === 403)) {
        test.skip(true, `The platform team "${TEAM}" is not set up: no status page to test`);
      }
      expect(list.ok(), `Listing monitors: ${list.status()} ${await list.text()}`).toBeTruthy();
      const items = ((await list.json()) as { items: { id: string; name: string }[] }).items;
      let monitorId = items.find((monitor) => monitor.name === MONITOR)?.id;
      if (!monitorId) {
        // A heartbeat makes no outbound request; the API checks no monitor under NODE_ENV=test,
        // so it stays "waiting for the first checks" and its alert recipient (the admin) gets
        // nothing.
        const me = await request.get(`${API_URL}/auth/me`, { headers });
        expect(me.ok(), `Reading the admin: ${me.status()}`).toBeTruthy();
        const adminId = ((await me.json()) as { id: string }).id;
        const created = await request.post(`${API_URL}/cloud/teams/${TEAM}/monitors`, {
          headers,
          data: {
            kind: 'HEARTBEAT',
            name: MONITOR,
            periodMinutes: 60,
            graceMinutes: 10,
            alertIds: [adminId],
          },
        });
        expect(
          created.ok(),
          `Creating the monitor: ${created.status()} ${await created.text()}`,
        ).toBeTruthy();
        monitorId = ((await created.json()) as { id: string }).id;
      }
      // Saving replaces the page's settings, so this is safe to repeat.
      const page = await request.put(`${API_URL}/cloud/teams/${TEAM}/status-page`, {
        headers,
        data: {
          enabled: true,
          title: TITLE,
          items: [{ monitorId, label: LABEL }],
          subscriptions: true,
        },
      });
      expect(
        page.ok(),
        `Saving the status page: ${page.status()} ${await page.text()}`,
      ).toBeTruthy();
      // The API caches the public page for 60 s, so this read comes after the setup.
      const platform = await request.get(`${API_URL}/cloud/platform/status`);
      test.skip(
        !process.env.CI && platform.status() === 404,
        'The API has no platform team (CLOUD_PLATFORM_TEAM_ID): no status page to test',
      );
      expect(platform.status()).toBe(200);
    } finally {
      await request.dispose();
    }
  });

  test('the root redirects to a language', async ({ page }) => {
    await page.goto(statusUrl('/'));
    await expect(page).toHaveURL(/\/\/status\.[^/]+\/(en|es)$/);
    await expect(page.getByRole('heading', { level: 1, name: TITLE })).toBeVisible();
  });

  for (const locale of ['en', 'es']) {
    test(`/${locale} shows the page with the monitor's public label`, async ({ page }) => {
      const response = await page.goto(statusUrl(`/${locale}`));
      expect(response?.status()).toBe(200);
      await expect(page.getByRole('heading', { level: 1, name: TITLE })).toBeVisible();
      await expect(page.getByText(LABEL)).toBeVisible();
      await expect(page.locator('html')).toHaveAttribute('lang', locale);
    });

    test(`/${locale} has no accessibility violations`, async ({ page }) => {
      await page.goto(statusUrl(`/${locale}`));
      await expect(page.getByText(LABEL)).toBeVisible();
      await scan(page);
    });
  }

  test('website sections go to the main host', async ({ page }) => {
    await page.goto(statusUrl('/en/blog'));
    await expect(page).toHaveURL(mainUrl('/en/blog'));
  });

  for (const path of ['/en/nope', '/en/status-site']) {
    test(`${path} is a 404 with the not-found page`, async ({ page }) => {
      const response = await page.goto(statusUrl(path));
      expect(response?.status()).toBe(404);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(
        "This page didn't make it to production.",
      );
    });
  }

  test('the subscribe form is the platform one and sends a confirmation email', async ({
    page,
  }) => {
    const email = `e2e-status-${runTag()}@codeqlick.test`;
    await page.goto(statusUrl('/en'));
    const box = page.getByRole('region', { name: 'Get updates by email' });
    await expect(box).toBeVisible();

    // Codeqlick is the only one responsible for the address here: no "on its behalf".
    const notice = box.getByText('Codeqlick is responsible for your address', { exact: false });
    await expect(notice).toBeVisible();
    await expect(notice).not.toContainText('on its behalf');
    // The policy is on the main host: a plain link there, never a prefetched one on this host.
    await expect(notice.getByRole('link', { name: 'privacy policy' })).toHaveAttribute(
      'href',
      mainUrl('/en/privacy#status-page-subscribers'),
    );

    // Forms sent less than 3 s after the page was served are taken for bots.
    await page.waitForTimeout(3200);
    await box.getByLabel('Your email').fill(email);
    await box.locator('input[name=acceptPrivacy]').check();
    await box.getByRole('button', { name: 'Subscribe', exact: true }).click();
    await expect(box.getByText('Check your inbox to confirm.')).toBeVisible();

    const mail = await mailTo(email, /Confirm your subscription to/);
    expect(mail.subject).toContain(TITLE);
  });
});
