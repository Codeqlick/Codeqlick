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

  test('has no accessibility violations in Spanish and English', async ({ page }) => {
    for (const locale of ['es', 'en']) {
      await page.goto(`/${locale}`);
      await page.waitForTimeout(2800);
      const result = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
      expect(result.violations, locale).toEqual([]);
    }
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
