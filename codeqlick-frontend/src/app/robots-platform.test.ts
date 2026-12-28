import { describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ host: 'codeqlick.com' }));
vi.mock('next/headers', () => ({ headers: async () => new Headers({ host: state.host }) }));

const { default: robots } = await import('./robots');

const disallow = async (host: string) => {
  state.host = host;
  const rules = (await robots()).rules as Array<{ disallow: string[] }>;
  return rules[0]!.disallow;
};

describe('the platform in robots.txt (architecture 6.3.1)', () => {
  it('leaves the console and the account pages of the platform out on the main host', async () => {
    const paths = await disallow('codeqlick.com');
    for (const path of ['/*/console', '/*/cli', '/*/invite', '/*/github', '/cli', '/invite']) {
      expect(paths).toContain(path);
    }
    // The pages anyone can read stay listed.
    for (const path of ['/*/docs', '/*/status', '/*/pricing', '/*/terms-of-use']) {
      expect(paths).not.toContain(path);
    }
  });

  it('is as it was on the apps’ hosts, the console’s own included', async () => {
    for (const host of ['cloud.codeqlick.com', 'meetings.codeqlick.com']) {
      const paths = await disallow(host);
      expect(paths).not.toContain('/*/console');
      expect(paths).toContain('/*/admin');
    }
  });
});
