import { describe, expect, it, vi } from 'vitest';

vi.mock('next/headers', () => ({
  headers: async () => new Headers({ host: 'menu.codeqlick.com' }),
}));

const { default: robots } = await import('./robots');

describe('the menu host’s robots.txt (architecture 4.20)', () => {
  it('disallows the plan page like the report form, short and with the route’s name', async () => {
    const rules = (await robots()).rules as Array<{ disallow: string[] }>;
    const { disallow } = rules[0]!;
    for (const path of ['/reportar$', '/plan$', '/*/reportar$', '/*/plan$', '/*/menu/']) {
      expect(disallow).toContain(path);
    }
    // Anchored: a menu called "plan-del-dia" stays listed.
    expect(disallow).not.toContain('/plan');
  });
});
