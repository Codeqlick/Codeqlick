import { expect, test as base, type BrowserContext } from '@playwright/test';

/**
 * `test` with a Content Security Policy watcher: every `securitypolicyviolation` a page raises
 * (enforced or report-only, in any document the test opens) fails the test at its end, with what
 * was blocked. A violation is never silenced here: it is reported, and the page or the policy is
 * what gets fixed (architecture 6.4). Specs that sign people in and open the console, the admin
 * panel or the portal use it instead of `@playwright/test`'s own.
 *
 * The watcher belongs to a browser context, not to a page: the `page` fixture's context is watched
 * by itself, and a spec that opens more contexts (`browser.newContext()`, `browser.newPage()`)
 * hands each one to the `watch` fixture.
 */
async function observe(context: BrowserContext, violations: string[]): Promise<void> {
  // Survives navigations, unlike a list kept in the page.
  await context.exposeFunction('__cqReportViolation', (description: string) => {
    violations.push(description);
  });
  await context.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      const report = (window as unknown as { __cqReportViolation?: (description: string) => void })
        .__cqReportViolation;
      report?.(
        `${event.violatedDirective} blocked ${event.blockedURI || 'inline'} on ${event.documentURI}` +
          ` (${event.disposition})`,
      );
    });
  });
}

type Fixtures = {
  /** Watches a browser context the spec opened itself; checked when the test ends. */
  watch: (context: BrowserContext) => Promise<void>;
};

export const test = base.extend<Fixtures>({
  watch: [
    async ({ page }, use) => {
      const violations: string[] = [];
      const watched = new Set<BrowserContext>();
      const watch = async (context: BrowserContext) => {
        if (watched.has(context)) return;
        watched.add(context);
        await observe(context, violations);
      };
      // The default context, which the `page` fixture lives in, is always watched.
      await watch(page.context());
      await use(watch);
      expect(violations, 'Content Security Policy violations').toEqual([]);
    },
    // Every test of a spec that uses this `test` is watched, whether or not it asks for `watch`.
    { auto: true },
  ],
});

export { expect };
