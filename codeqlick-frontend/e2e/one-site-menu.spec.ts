import { expect, test, type Page } from '@playwright/test';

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
    // Where each link goes, not whether it is the current one; the language switch's links
    // (`hreflang`) change with the page.
    const links = async (selector: string) =>
      page
        .locator(selector)
        .first()
        .locator('a:not([hreflang])')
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

/**
 * A document keeps the image policy it was loaded with: between the website and the platform's
 * pages every link must be a full page load, never a client-side navigation (architecture 6.3.1).
 */
async function loadsNewDocument(page: Page, from: string, link: RegExp | string, to: RegExp) {
  await page.goto(from);
  await page.evaluate(() => {
    (window as unknown as { __document: number }).__document = 1;
  });
  await page.locator('header').first().getByRole('link', { name: link }).first().click();
  await page.waitForURL(to);
  expect(
    await page.evaluate(() => (window as unknown as { __document?: number }).__document),
    `${from} -> ${to}`,
  ).toBeUndefined();
}

test('between the website and the platform’s pages every link loads a new document', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1366, height: 800 });
  await loadsNewDocument(page, '/es/docs', 'Blog', /\/es\/blog$/);
  await loadsNewDocument(page, '/es/docs', 'Apps', /\/es\/apps$/);
  await loadsNewDocument(page, '/es/report', 'Precios', /\/es\/pricing$/);
  await loadsNewDocument(page, '/es/terms-of-use', 'Documentación', /\/es\/docs$/);
  await loadsNewDocument(page, '/es/blog', 'Documentación', /\/es\/docs$/);
  // From the website's footer to the report form, and the other way.
  await page.goto('/es');
  await page.evaluate(() => {
    (window as unknown as { __document: number }).__document = 1;
  });
  await page.locator('footer').getByRole('link', { name: 'Denunciar una página' }).click();
  await page.waitForURL(/\/es\/report$/);
  expect(
    await page.evaluate(() => (window as unknown as { __document?: number }).__document),
  ).toBeUndefined();
});
