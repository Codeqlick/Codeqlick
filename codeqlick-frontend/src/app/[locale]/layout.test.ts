import { describe, expect, it, vi } from 'vitest';
import LocaleLayout from './layout';

const request = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock('next/headers', () => ({ headers: async () => request.headers }));
vi.mock('next/server', () => ({ connection: async () => undefined }));
vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string) => key,
  setRequestLocale: () => undefined,
}));
vi.mock('@/i18n/ClientMessages', () => ({ ClientMessages: () => null }));
vi.mock('@/components/layout/ErrorReporter', () => ({ ErrorReporter: () => null }));
vi.mock('../fonts', () => ({ fontVariables: '' }));

async function htmlLang(header?: string) {
  request.headers = new Headers(header ? { 'x-page-lang': header } : {});
  const element = await LocaleLayout({
    children: null,
    params: Promise.resolve({ locale: 'en' }),
  });
  return element.props.lang;
}

describe('<html lang> (architecture 4.20, 3d)', () => {
  it('is the URL’s locale, or French or German when the proxy says so', async () => {
    expect(await htmlLang()).toBe('en');
    expect(await htmlLang('fr')).toBe('fr');
    expect(await htmlLang('de')).toBe('de');
    expect(await htmlLang('pt')).toBe('en');
  });
});
