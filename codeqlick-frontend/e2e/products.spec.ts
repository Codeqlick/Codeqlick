import { expect, test, type Page } from '@playwright/test';

/*
 * The product pages and the header's Product menu (architecture 6.2). The accessibility and CSP
 * scans of the seven addresses are in a11y.spec.ts and csp.spec.ts.
 */
const SLUGS = ['hosting', 'databases', 'storage', 'forms', 'analytics', 'monitoring'];

async function menuButton(page: Page) {
  const button = page.locator('header nav').getByRole('button', { name: 'Producto' });
  await expect(button).toBeVisible();
  return button;
}

test.describe('the Product menu on a wide screen', () => {
  test.use({ viewport: { width: 1366, height: 800 } });

  test('opens with the mouse, lists the six products and closes on leaving', async ({ page }) => {
    await page.goto('/es');
    const button = await menuButton(page);
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await button.hover();
    await expect(button).toHaveAttribute('aria-expanded', 'true');
    const panel = page.locator(`#${await button.getAttribute('aria-controls')}`);
    await expect(panel.getByRole('link')).toHaveCount(SLUGS.length + 1);
    await page.mouse.move(600, 600);
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    // A click opens it and it stays open under the pointer.
    await button.click();
    await expect(button).toHaveAttribute('aria-expanded', 'true');
    await panel.getByRole('link', { name: /Formularios/ }).click();
    await expect(page).toHaveURL(/\/es\/products\/forms$/);
    await expect(
      page.locator('header nav').getByRole('button', { name: 'Producto' }),
    ).toHaveAttribute('aria-current', 'page');
  });

  test('works with the keyboard: open, move through it, Escape gives the focus back', async ({
    page,
  }) => {
    await page.goto('/es');
    const button = await menuButton(page);
    await button.focus();
    await page.keyboard.press('Enter');
    await expect(button).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Tab');
    await expect(page.locator(':focus')).toHaveAttribute('href', /\/es\/products\/hosting$/);
    await page.keyboard.press('Escape');
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await expect(button).toBeFocused();
    // Tabbing out of the menu closes it.
    await page.keyboard.press('Enter');
    await expect(button).toHaveAttribute('aria-expanded', 'true');
    for (let i = 0; i < 8; i++) await page.keyboard.press('Tab');
    await expect(button).toHaveAttribute('aria-expanded', 'false');
  });

  test('after a mouse click Enter closes it, a click outside closes it and a product link still works', async ({
    page,
  }) => {
    await page.goto('/es');
    const button = await menuButton(page);
    await button.click();
    await expect(button).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Enter');
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await button.click();
    await page.mouse.click(600, 600);
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    // Opened with the keyboard, then a click on a product goes there.
    await button.focus();
    await page.keyboard.press('Enter');
    const panel = page.locator(`#${await button.getAttribute('aria-controls')}`);
    await panel.getByRole('link', { name: /Monitores/ }).click();
    await expect(page).toHaveURL(/\/es\/products\/monitoring$/);
    // "See all products" is the current page only on the list.
    await button.hover();
    await expect(panel.locator('a[aria-current="page"]')).toHaveCount(1);
    await expect(panel.getByRole('link', { name: 'Ver todos los productos' })).not.toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  test('fits a window 520 px high, with "See all products" in view', async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 520 });
    await page.goto('/es');
    const button = await menuButton(page);
    await button.click();
    const all = page.getByRole('link', { name: 'Ver todos los productos' }).first();
    await expect(all).toBeInViewport();
  });

  test('is the same in the frame of the documentation, and its links load a new document', async ({
    page,
  }) => {
    await page.goto('/es/docs');
    const button = await menuButton(page);
    await page.evaluate(() => {
      (window as unknown as { __document: number }).__document = 1;
    });
    await button.click();
    await page
      .getByRole('link', { name: /Analítica/ })
      .first()
      .click();
    await page.waitForURL(/\/es\/products\/analytics$/);
    expect(
      await page.evaluate(() => (window as unknown as { __document?: number }).__document),
    ).toBeUndefined();
  });
});

test.describe('the Product menu on a phone', () => {
  test.use({ viewport: { width: 390, height: 800 }, hasTouch: true });

  test('lists the products under its heading in the phone menu, with no sideways scroll', async ({
    page,
  }) => {
    await page.goto('/es');
    await page.getByRole('button', { name: 'Abrir menú' }).tap();
    const menu = page.locator('#mobile-nav-panel');
    await expect(menu.getByRole('link', { name: 'Producto', exact: true })).toHaveAttribute(
      'href',
      '/es/products',
    );
    for (const name of [
      'Hosting',
      'Bases de datos',
      'Almacenamiento',
      'Formularios',
      'Analítica',
      'Monitores',
    ]) {
      await expect(menu.getByRole('link', { name })).toBeVisible();
    }
    await menu.getByRole('link', { name: 'Analítica' }).tap();
    await page.waitForURL(/\/es\/products\/analytics$/);
    const widths = await page.evaluate(() => [
      document.documentElement.scrollWidth,
      document.documentElement.clientWidth,
    ]);
    expect(widths[0]).toBe(widths[1]);
  });
});

test.describe('a product page', () => {
  test.use({ viewport: { width: 1366, height: 800 } });

  test('has its parts, a code block that copies and a link to the right heading of the docs', async ({
    page,
    context,
    baseURL,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], {
      origin: new URL(baseURL ?? 'http://localhost:3001').origin,
    });
    await page.goto('/en/products/hosting');
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
    await expect(page.getByRole('heading', { level: 2 }).first()).toBeVisible();
    const block = page.locator('pre').first();
    const expected = ((await block.locator('code').textContent()) ?? '').replace(/\n$/, '');
    expect(expected).toContain('deploy dist --prod');
    await block.locator('xpath=..').getByRole('button').click();
    const squash = (text: string) => text.replace(/\s+/g, ' ').trim();
    expect(squash(await page.evaluate(() => navigator.clipboard.readText()))).toBe(
      squash(expected),
    );
    // A question opens and closes.
    const question = page.locator('details').first();
    await question.locator('summary').click();
    await expect(question).toHaveAttribute('open', '');
    // The link to the documentation lands on a heading that exists.
    const docs = page.getByRole('link', { name: /Documentation: Deployments and previews/ });
    // One link after the code; without the public offer, another in the place of the limits.
    await expect(docs.first()).toBeVisible();
    for (const link of await docs.all()) {
      await expect(link).toHaveAttribute('href', '/en/docs#deployments-and-previews');
    }
    await docs.first().click();
    await page.waitForURL(/\/en\/docs#deployments-and-previews$/);
    await expect(page.locator('#deployments-and-previews')).toBeVisible();
  });

  test('every product page and the list answer in both languages, with their canonical and hreflang', async ({
    page,
  }) => {
    for (const locale of ['es', 'en']) {
      for (const path of ['', ...SLUGS.map((slug) => `/${slug}`)]) {
        const response = await page.goto(`/${locale}/products${path}`);
        expect(response?.status(), `${locale}${path}`).toBe(200);
        await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
          'href',
          new RegExp(`/${locale}/products${path}$`),
        );
        await expect(page.locator('link[rel="alternate"][hreflang]')).toHaveCount(3);
      }
    }
    expect((await page.goto('/es/products/nada'))?.status()).toBe(404);
  });
});
