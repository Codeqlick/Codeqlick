import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { AXE_TAGS } from './helpers';

/*
 * The public pages of Menu, Citas and Meetings and /apps (architecture 6.2, slice 3), signed out,
 * in both languages: one h1, a picture hidden from screen readers, the questions as data and as
 * text, no sideways scroll and no axe violation. Nothing needs the API's public offer: Menu's
 * plan table is checked only when it is shown.
 */
const APPS = [
  { app: 'menu', es: 'Cómo funciona', en: 'How it works' },
  { app: 'citas', es: 'Cómo funciona', en: 'How it works' },
  { app: 'meetings', es: 'Cómo funciona', en: 'How it works' },
] as const;

function appUrl(app: string, baseURL: string | undefined): string {
  const url = new URL(baseURL ?? 'http://localhost:3001');
  url.hostname = `${app}.${url.hostname}`;
  return url.origin;
}

async function noSidewaysScroll(page: Page, label: string) {
  const [scroll, client] = await page.evaluate(() => [
    document.documentElement.scrollWidth,
    document.documentElement.clientWidth,
  ]);
  expect(scroll, label).toBe(client);
}

async function axe(page: Page, label: string) {
  await page.waitForLoadState('networkidle');
  let builder = new AxeBuilder({ page }).withTags(AXE_TAGS);
  if (!process.env.CI) builder = builder.exclude('nextjs-portal');
  const { violations } = await builder.analyze();
  expect(
    violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
    label,
  ).toEqual([]);
}

for (const { app, es, en } of APPS) {
  for (const locale of ['es', 'en'] as const) {
    test(`${app} (${locale}): header, picture, steps, examples and questions`, async ({
      page,
      baseURL,
    }) => {
      await page.setViewportSize({ width: 1366, height: 768 });
      await page.goto(`${appUrl(app, baseURL)}/${locale}`);
      await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
      await expect(page.locator('main figure [aria-hidden="true"]').first()).toBeAttached();
      await expect(page.locator('main figure figcaption')).toHaveCount(1);
      await expect(page.locator('main figure [style]')).toHaveCount(0);
      await expect(
        page.getByRole('heading', { level: 2, name: locale === 'es' ? es : en }),
      ).toBeVisible();
      await expect(page.locator('main ol > li')).toHaveCount(3);
      // Three examples, one card each.
      await expect(page.locator('main section[aria-labelledby="examples"] li')).toHaveCount(3);
      await expect(page.locator('link[rel="canonical"]')).toHaveCount(1);
      await expect(page.locator('link[rel="alternate"][hreflang]')).toHaveCount(3);
      // A shared link previews the app, not the platform.
      await expect(page.locator('meta[property="og:url"]')).toHaveAttribute(
        'content',
        new RegExp('^https?://' + app + '\\.[^/]+/' + locale + '$'),
      );
      await expect(page.locator('meta[property="og:title"]')).toHaveAttribute(
        'content',
        /— Codeqlick$/,
      );

      // The FAQ data is the visible text.
      const data = await page.evaluate(() => {
        const script = document.querySelector('script[type="application/ld+json"]');
        return JSON.parse(script?.textContent ?? '{}') as {
          '@type': string;
          mainEntity: { name: string; acceptedAnswer: { text: string } }[];
        };
      });
      expect(data['@type']).toBe('FAQPage');
      const questions = await page.locator('main details > summary').allTextContents();
      const answers = await page.locator('main details > p').allTextContents();
      expect(questions).toEqual(data.mainEntity.map((item) => item.name));
      expect(answers).toEqual(data.mainEntity.map((item) => item.acceptedAnswer.text));
      await page.locator('main details > summary').first().click();
      await expect(page.locator('main details').first()).toHaveAttribute('open', '');

      await axe(page, `${app}/${locale} at 1366`);
    });
  }

  test(`${app}: no sideways scroll from 320 to 1366, axe clean at 320`, async ({
    page,
    baseURL,
  }) => {
    for (const width of [320, 390, 768, 1060, 1366]) {
      await page.setViewportSize({ width, height: 800 });
      for (const locale of ['es', 'en']) {
        await page.goto(`${appUrl(app, baseURL)}/${locale}`);
        await noSidewaysScroll(page, `${app}/${locale} at ${width}`);
      }
    }
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto(`${appUrl(app, baseURL)}/es`);
    await axe(page, `${app} at 320`);
  });
}

test('meetings keeps its "join a meeting" box in view: on a computer and high on a phone', async ({
  page,
  baseURL,
}) => {
  for (const [width, height] of [
    [1366, 768],
    [390, 844],
  ]) {
    await page.setViewportSize({ width: width!, height: height! });
    await page.goto(`${appUrl('meetings', baseURL)}/es`);
    const input = page.getByLabel('Código o enlace de la sala');
    const button = page.getByRole('button', { name: 'Entrar' });
    await expect(input).toBeInViewport({ ratio: 1 });
    await expect(button).toBeInViewport({ ratio: 1 });
    // 16 px, so phones don't zoom into it.
    const size = await input.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    expect(size).toBeGreaterThanOrEqual(16);
  }
});

test('menu’s picture has a real QR and names the address it opens', async ({ page, baseURL }) => {
  await page.goto(`${appUrl('menu', baseURL)}/en`);
  await expect(page.locator('main figure svg').first()).toBeAttached();
  await expect(page.locator('main figure')).toContainText(/menu\.[a-z.]+/);
});

test('/apps: three cards with a picture each and their buttons on one line', async ({ page }) => {
  for (const locale of ['es', 'en']) {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(`/${locale}/apps`);
    const cards = page.locator('main section[aria-label] > ul > li');
    await expect(cards).toHaveCount(3);
    const tops = await cards
      .locator('a')
      .evaluateAll((links) => links.map((link) => Math.round(link.getBoundingClientRect().top)));
    expect(new Set(tops).size).toBe(1);
    await expect(page.locator('main [aria-hidden="true"]')).toHaveCount(3);
    for (const width of [320, 768, 1060, 1366]) {
      await page.setViewportSize({ width, height: 800 });
      await noSidewaysScroll(page, `/apps ${locale} at ${width}`);
    }
    await page.setViewportSize({ width: 1366, height: 768 });
    await axe(page, `/apps ${locale} at 1366`);
    await page.setViewportSize({ width: 320, height: 800 });
    await axe(page, `/apps ${locale} at 320`);
  }
});
