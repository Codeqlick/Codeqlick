import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { EmailOffNote } from './EmailOffNote';

vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string) => key,
}));
vi.mock('@/lib/account-links', () => ({
  accountUrl: (locale: string, path: string) => `https://account.example.com/${locale}${path}`,
}));

const render = async (members: Array<{ emailOff?: string[] }>, kind: string) =>
  renderToStaticMarkup(await EmailOffNote({ locale: 'es', members, kind }));

describe('EmailOffNote', () => {
  it('links "Your email settings" on the account site when a listed member has the kind off', async () => {
    const html = await render([{}, { emailOff: ['cloudMonitors'] }], 'cloudMonitors');
    expect(html).toContain('emailSettings.note');
    expect(html).toContain('href="https://account.example.com/es/notifications"');
    expect(html).toContain('emailSettings.link');
  });

  it('only links the settings, without the note, when nobody has it off or only another kind', async () => {
    for (const members of [[{}, {}], [{ emailOff: ['cloudForms'] }]]) {
      const html = await render(members, 'cloudMonitors');
      expect(html).not.toContain('emailSettings.note');
      expect(html).toContain('href="https://account.example.com/es/notifications"');
    }
  });
});
