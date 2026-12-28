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
    for (const name of ['console', 'cli', 'invite', 'github']) {
      for (const prefix of ['', '/en', '/es']) {
        for (const form of ['$', '/', '?']) expect(paths).toContain(`${prefix}/${name}${form}`);
      }
    }
    // Exact forms: no prefix that would also block `/es/blog/clientes-…` or `/en/blog/github-…`.
    expect(paths).not.toContain('/*/cli');
    expect(paths).not.toContain('/*/github');
    expect(paths.filter((path) => path.includes('*') && /cli|github/.test(path))).toEqual([]);
    // The pages anyone can read stay listed.
    for (const path of ['/es/docs', '/es/status', '/es/pricing', '/es/terms-of-use']) {
      expect(paths).not.toContain(path);
    }
  });

  it('is as it was on the apps’ hosts', async () => {
    const paths = await disallow('meetings.codeqlick.com');
    expect(paths).not.toContain('/es/console$');
    expect(paths).toContain('/*/admin');
  });

  it('lets search engines follow every redirect of the old console host', async () => {
    state.host = 'cloud.codeqlick.com';
    expect((await robots()).rules).toEqual([{ userAgent: '*', allow: '/' }]);
  });
});
