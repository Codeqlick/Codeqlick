import { expect, test as base } from '@playwright/test';

/**
 * `test` with a Content Security Policy watcher: every `securitypolicyviolation` the page raises
 * (enforced or report-only, in any document the test opens) fails the test at its end, with what
 * was blocked. A violation is never silenced here: it is reported, and the page or the policy is
 * what gets fixed (architecture 6.4). Specs that sign people in and open the console, the admin
 * panel or the portal use it instead of `@playwright/test`'s own.
 */
export const test = base.extend({
  page: async ({ page }, use) => {
    const violations: string[] = [];
    // Survives navigations, unlike a list kept in the page.
    await page.exposeFunction('__cqReportViolation', (description: string) => {
      violations.push(description);
    });
    await page.addInitScript(() => {
      document.addEventListener('securitypolicyviolation', (event) => {
        const report = (
          window as unknown as { __cqReportViolation?: (description: string) => void }
        ).__cqReportViolation;
        report?.(
          `${event.violatedDirective} blocked ${event.blockedURI || 'inline'} on ${event.documentURI}` +
            ` (${event.disposition})`,
        );
      });
    });
    await use(page);
    expect(violations, 'Content Security Policy violations').toEqual([]);
  },
});

export { expect };
