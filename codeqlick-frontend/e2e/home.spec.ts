import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { AXE_TAGS } from './helpers';

/* The home page (architecture 6.2): the picture, the six products, the example and the questions. */
const SLUGS = ['hosting', 'databases', 'storage', 'forms', 'analytics', 'monitoring'];

test.describe('the home page', () => {
  test.use({ viewport: { width: 1366, height: 800 } });

  test('opens each product page from its card', async ({ page }) => {
    for (const slug of SLUGS) {
      await page.goto('/es');
      await page.locator(`a[data-umami-event="cta-home-product-${slug}"]`).click();
      await expect(page).toHaveURL(new RegExp(`/es/products/${slug}$`));
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    }
  });

  test('keeps the sign-up and documentation buttons in the first screen', async ({ page }) => {
    await page.goto('/en');
    await expect(page.locator('[data-umami-event="cta-home-signup"]')).toBeInViewport();
    await expect(page.locator('[data-umami-event="cta-home-docs"]')).toBeInViewport();
  });

  test('opens a question and shows its answer', async ({ page }) => {
    await page.goto('/es');
    const first = page.locator('details').first();
    await first.locator('summary').click();
    await expect(first.locator('p')).toBeVisible();
  });

  test('shows the picture finished, and still, with reduced motion', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/es');
    const fresh = page.locator('figure [class*="fresh"]');
    await expect(fresh).toBeVisible();
    expect(await fresh.evaluate((el) => getComputedStyle(el).animationName)).toBe('none');
    expect(await fresh.evaluate((el) => getComputedStyle(el).opacity)).toBe('1');
  });

  test("keeps the picture's text readable all through its movement", async ({ page }) => {
    await page.goto('/es');
    const picture = page.locator('figure').first();
    await expect(picture).toBeVisible();
    for (const time of [0, 100, 300, 700, 1100, 1300, 1900, 2100, 4000]) {
      const faded = await picture.evaluate((figure, at) => {
        for (const animation of figure.getAnimations({ subtree: true })) {
          animation.pause();
          animation.currentTime = at;
        }
        return [...figure.querySelectorAll('*')]
          .filter((el) => Number(getComputedStyle(el).opacity) < 1)
          .map((el) => el.className);
      }, time);
      expect(faded, `at ${time} ms`).toEqual([]);
    }
  });

  test('has no accessibility violations in Spanish and English, at 1366 and 320', async ({
    page,
  }) => {
    for (const width of [1366, 320]) {
      await page.setViewportSize({ width, height: 800 });
      for (const locale of ['es', 'en']) {
        await page.goto(`/${locale}`);
        const result = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
        expect(result.violations, `${locale} at ${width}`).toEqual([]);
      }
    }
  });

  test('shows, word for word, the questions it gives search engines', async ({ page }) => {
    for (const locale of ['es', 'en']) {
      await page.goto(`/${locale}`);
      const data = await page.evaluate(() => {
        const scripts = [...document.querySelectorAll('script[type="application/ld+json"]')];
        const faq = scripts
          .map((node) => JSON.parse(node.textContent ?? '{}') as Record<string, unknown>)
          .find((entry) => entry['@type'] === 'FAQPage') as {
          mainEntity: { name: string; acceptedAnswer: { text: string } }[];
        };
        return faq.mainEntity.map((item) => [item.name, item.acceptedAnswer.text]);
      });
      expect(data, locale).toHaveLength(4);
      const visible = await page
        .locator('details')
        .evaluateAll((nodes) =>
          nodes.map((node) => [
            node.querySelector('summary')?.textContent ?? '',
            node.querySelector('p')?.textContent ?? '',
          ]),
        );
      expect(visible, locale).toEqual(data);
    }
  });

  test('the example publishes a folder the command can find, and its box is reachable at 320', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto('/es');
    const block = page.locator('section[aria-labelledby="example-title"] pre');
    // Every box that can scroll can be reached with the keyboard; the command wraps instead.
    for (const pre of await block.all()) {
      const scrolls = await pre.evaluate((el) => el.scrollWidth > el.clientWidth);
      if (scrolls) await expect(pre).toHaveAttribute('tabindex', '0');
    }
    await expect(page.getByText('dist/index.html', { exact: true })).toBeVisible();
  });
});

test.describe('the home page has no sideways scroll', () => {
  for (const width of [320, 390, 768, 1060, 1366]) {
    test(`at ${width}px wide`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      for (const locale of ['es', 'en']) {
        await page.goto(`/${locale}`);
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(overflow, `${locale} at ${width}`).toBeLessThanOrEqual(0);
      }
    });
  }
});
