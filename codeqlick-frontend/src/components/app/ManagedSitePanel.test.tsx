import { createTranslator } from 'use-intl';
import { prerender } from 'react-dom/static';
import { describe, expect, it, vi } from 'vitest';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import type { ManagedSite, SiteMenu } from '@/lib/api/types';
import { ManagedSitePanel } from './ManagedSitePanel';

vi.mock('next-intl/server', () => ({
  getTranslations: async ({ locale, namespace }: { locale: 'en' | 'es'; namespace: string }) =>
    createTranslator({
      locale,
      messages: { en, es }[locale] as never,
      namespace: namespace as never,
    }),
  getMessages: async () => ({}),
}));
// The server actions import the API client and `next/cache`: only their names matter here.
vi.mock('@/app/[locale]/admin/projects/site-actions', () => {
  const action = async () => ({ status: 'idle' });
  return Object.fromEntries(
    [
      'buildSiteAction',
      'checkSiteDomainAction',
      'createSiteAction',
      'deleteSiteAction',
      'migrateSiteMenuAction',
      'restoreSiteRevisionAction',
      'saveSiteContentAction',
      'setSiteMenuAction',
      'setSiteMenuLinkAction',
      'unlinkSiteMenuAction',
      'updateSiteDomainAction',
    ].map((name) => [name, action]),
  );
});
vi.mock('@/components/editor/SiteNews', () => ({ SiteNews: () => null }));
vi.mock('./DeleteForm', () => ({ DeleteForm: () => null }));
vi.mock('@/i18n/ClientMessages', () => ({
  APP_NAMESPACES: [],
  ClientMessages: ({ children }: { children: React.ReactNode }) => children,
}));

const menu: SiteMenu = {
  enabled: true,
  published: false,
  legacy: false,
  updating: false,
  failed: false,
  visible: true,
  link: null,
  available: [],
};
const site = (override: Partial<SiteMenu> = {}): ManagedSite =>
  ({
    projectId: 'p1',
    slug: 'bar-alba',
    status: 'LIVE',
    previewUrl: 'https://bar-alba.preview.example',
    domain: null,
    domainState: null,
    mailState: null,
    lastBuildAt: null,
    lastBuildError: null,
    menuEnabled: true,
    newsEnabled: false,
    content: {},
    updatedAt: '2026-11-29T10:00:00.000Z',
    menu: { ...menu, ...override },
  }) as unknown as ManagedSite;

async function render(locale: 'en' | 'es', managed: ManagedSite): Promise<string> {
  // `prerender` waits for the async server components nested in the panel.
  const { prelude } = await prerender(
    await ManagedSitePanel({
      locale,
      projectId: 'p1',
      projectName: 'Bar Alba',
      site: managed,
      revisions: [],
      news: null,
    }),
  );
  return new Response(prelude).text();
}

describe('Admin → project → website: where /carta gets its menu (part 2b)', () => {
  it('offers "Move the old menu" only while the site is legacy', async () => {
    const legacy = await render('en', site({ legacy: true }));
    expect(legacy).toContain('Move the old menu');
    expect(legacy).toContain('Not linked: the site still shows the menu in its own content');
    for (const other of [{}, { legacy: false, migration: { migratedAt: null, note: null } }]) {
      const html = await render('en', site(other));
      expect(html).not.toContain('Move the old menu');
    }
    expect(await render('es', site({ legacy: true }))).toContain('Pasar la carta antigua');
    expect(await render('es', site())).not.toContain('Pasar la carta antigua');
  });

  it('does not offer the move to a linked site', async () => {
    const html = await render(
      'en',
      site({
        published: true,
        link: {
          id: 'm1',
          slug: 'bar-alba',
          businessName: 'Bar Alba',
          enabled: true,
          suspended: false,
          hasEnglish: false,
          updatedAt: '2026-11-29T10:00:00.000Z',
        },
        migration: { migratedAt: '2026-11-29T09:00:00.000Z', note: null },
      }),
    );
    expect(html).not.toContain('Move the old menu');
    expect(html).toContain('Stop showing the menu');
    expect(html).toContain('/editar/m1');
    expect(html).toContain('The old menu was moved to the Menu app on');
  });

  it('shows the issues of a failed move on a legacy site and the note of a done one otherwise', async () => {
    const note = '- menu.intro: too long';
    const failed = await render(
      'en',
      site({ legacy: true, migration: { migratedAt: null, note } }),
    );
    expect(failed).toContain('could not be moved');
    expect(failed).toContain(note);
    expect(failed).toContain('Move the old menu');

    const done = await render('en', site({ migration: { migratedAt: null, note } }));
    expect(done).toContain('Note from moving the old menu');
    expect(done).not.toContain('could not be moved');
    expect(done).toContain(note);
  });

  it('lists the menus that could be linked, or says there are none', async () => {
    const withMenus = await render(
      'es',
      site({ available: [{ id: 'm2', slug: 'otra', businessName: 'Otra', language: 'ES' }] }),
    );
    expect(withMenus).toContain('Otra (otra)');
    expect(await render('es', site())).toContain('El cliente no tiene ninguna carta que enlazar');
  });

  const link = {
    id: 'm1',
    slug: 'bar-alba',
    businessName: 'Bar Alba',
    enabled: true,
    suspended: false,
    hasEnglish: false,
    updatedAt: '2026-11-29T10:00:00.000Z',
  };

  it('asks to tick a box before unlinking and never posts an empty menu id', async () => {
    const html = await render('en', site({ link }));
    expect(html).toContain('Yes, stop showing the menu on this website');
    expect(html).toContain('name="confirm"');
    expect(html).not.toContain('name="menuId" value=""');
  });

  it('says nothing to show and a failed update, and hides the select while the extra is off', async () => {
    expect(await render('en', site({ link, visible: false }))).toContain('has nothing to show');
    expect(await render('en', site({ link, failed: true, updating: true }))).toContain(
      'The last build of the site failed',
    );
    const off = {
      ...site({
        link,
        available: [{ id: 'm2', slug: 'x', businessName: 'X', language: 'ES' as const }],
      }),
      menuEnabled: false,
    };
    const html = await render('es', off);
    expect(html).toContain('El extra de la carta está desactivado');
    expect(html).not.toContain('name="menuId"');
  });
});
