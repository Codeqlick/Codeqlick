import { expect, test } from '@playwright/test';

/*
 * The website's public pages share one header and one footer (architecture 6.3.1): the
 * documentation, the terms and the report form wear the website's frame, like the home page and
 * pricing. The console keeps its own.
 */
const PATHS = ['/es', '/es/pricing', '/es/docs', '/es/report', '/es/terms-of-use'];

test('the header and the footer are the same on every public page', async ({ page }) => {
  let reference: { header: string[]; footer: string[] } | null = null;
  for (const path of PATHS) {
    const response = await page.goto(path);
    expect(response?.status(), path).toBe(200);
    const header = page.locator('header').first();
    await expect(header, path).toBeVisible();
    // Where each link goes, not whether it is the current one.
    const links = async (selector: string) =>
      page
        .locator(selector)
        .first()
        .locator('a')
        .evaluateAll((anchors) =>
          anchors
            .map((anchor) => `${anchor.textContent?.trim()} ${anchor.getAttribute('href')}`)
            .toSorted(),
        );
    const current = { header: await links('header'), footer: await links('footer') };
    reference ??= current;
    expect(current.header, path).toEqual(reference.header);
    expect(current.footer, path).toEqual(reference.footer);
    await expect(page.locator('#main'), path).toHaveCount(1);
    await expect(page.locator('a.skip-link'), path).toHaveCount(1);
    // The console's menu button is not here.
    await expect(page.getByRole('button', { name: /^(Menú|Menu)$/ }), path).toHaveCount(0);
  }
  // The terms and the report form are reachable from the footer.
  const footer = await page
    .locator('footer')
    .first()
    .locator('a')
    .evaluateAll((as) => as.map((a) => a.getAttribute('href')));
  expect(footer).toEqual(expect.arrayContaining(['/es/terms-of-use', '/es/report']));
});

test('the current section is marked in the header', async ({ page }) => {
  for (const [path, name] of [
    ['/es/docs', 'Documentación'],
    ['/es/pricing', 'Precios'],
  ] as const) {
    await page.goto(path);
    const current = page.locator('header nav > a[aria-current="page"]');
    await expect(current, path).toHaveCount(1);
    await expect(current, path).toHaveText(name);
  }
});
