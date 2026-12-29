import { describe, expect, it, vi } from 'vitest';

vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string) => key,
  setRequestLocale: () => undefined,
}));
vi.mock('@/components/layout/AppHeader', () => ({ AppHeader: () => null }));
vi.mock('@/components/layout/AppFrame', () => ({ AppFrame: () => null }));
vi.mock('@/components/layout/AppFooter', () => ({ AppFooter: () => null }));
vi.mock('@/components/app/ActionForm', () => ({}));
vi.mock('@/i18n/ClientMessages', () => ({ APP_NAMESPACES: {}, ClientMessages: () => null }));
vi.mock('@/i18n/navigation', () => ({ WebappProvider: () => null }));
vi.mock('@/lib/auth/session', () => ({ getCurrentUser: async () => null }));
vi.mock('@/lib/webapp-request', () => ({ requestShortApp: async () => 'cloud' }));
vi.mock('./actions', () => ({ reportAction: async () => undefined }));

const layout = await import('./layout');
const report = await import('./(public)/report/page');
const params = Promise.resolve({ locale: 'en' });

describe('canonical addresses of the console', () => {
  it('drops the home page’s canonical instead of inheriting it from the root layout', async () => {
    const meta = await layout.generateMetadata({ children: null, params });
    // An absent key would inherit; an empty object replaces the parent's.
    expect(meta.alternates).toEqual({});
    expect(meta.openGraph).not.toHaveProperty('url');
  });

  it('gives the public report form its own', async () => {
    const meta = await report.generateMetadata({ params });
    expect(meta.alternates?.canonical).toBe('https://codeqlick.com/en/report');
    expect(meta.alternates?.languages).toMatchObject({ es: 'https://codeqlick.com/es/report' });
  });
});
