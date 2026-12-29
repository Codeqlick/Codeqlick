import { describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ host: 'meetings.codeqlick.com' }));
vi.mock('next/headers', () => ({ headers: async () => new Headers({ host: state.host }) }));
vi.mock('next/server', () => ({ connection: async () => undefined }));

const { default: sitemap } = await import('./sitemap');
const { default: robots } = await import('./robots');

describe('the Meetings and Citas hosts list their own home', () => {
  it.each(['meetings', 'citas'])('%s: both languages, each with its alternates', async (app) => {
    state.host = `${app}.codeqlick.com`;
    const entries = await sitemap();
    expect(entries.map((entry) => entry.url).toSorted()).toEqual([
      expect.stringMatching(new RegExp(`^https?://${app}\\.[^/]+/en$`)),
      expect.stringMatching(new RegExp(`^https?://${app}\\.[^/]+/es$`)),
    ]);
    expect(Object.keys(entries[0]!.alternates!.languages!).toSorted()).toEqual(['en', 'es']);
    expect((await robots()).sitemap).toMatch(new RegExp(`^https?://${app}\\.[^/]+/sitemap.xml$`));
  });
});
