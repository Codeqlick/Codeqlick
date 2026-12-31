import { createTranslator } from 'use-intl';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import type { ActivityEntry } from '@/lib/api/types';
import { ActivityList } from './ActivityList';

const catalogues = { en, es } as const;

// The real catalogues and ICU engine: only the server-side lookup is swapped for the client one.
vi.mock('next-intl/server', () => ({
  getTranslations: async ({ locale, namespace }: { locale: 'en' | 'es'; namespace: string }) =>
    createTranslator({
      locale,
      messages: catalogues[locale] as never,
      namespace: namespace as never,
    }),
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

function entry(
  action: string,
  type: string,
  details: Record<string, unknown> | null = null,
): ActivityEntry {
  return {
    id: `${action}-${JSON.stringify(details)}`,
    action,
    createdAt: '2026-11-29T10:00:00.000Z',
    actor: { id: 'u1', name: 'Ada', email: 'ada@example.com' },
    target: { type, id: 't1', label: 'Bar Alba' },
    details,
  } as unknown as ActivityEntry;
}

async function sentence(locale: 'en' | 'es', item: ActivityEntry): Promise<string> {
  const html = renderToStaticMarkup(await ActivityList({ entries: [item], locale }));
  return html.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ');
}

const NEW_ACTIONS: Array<[string, string]> = [
  ['project.site_menu_linked', 'project'],
  ['project.site_menu_unlinked', 'project'],
  ['project.site_menu_migrated', 'project'],
  ['project.site_menu_migration_issues', 'project'],
  ['menu.team_edit', 'menu'],
  ['menu.suspend', 'menu'],
  ['menu.unsuspend', 'menu'],
  ['menu.plan_changed', 'menu'],
];

describe('the activity labels of the menus in websites (architecture 4.20, 2b)', () => {
  it.each(['en', 'es'] as const)(
    'names every new action in %s, never as unknown',
    async (locale) => {
      for (const [action, type] of NEW_ACTIONS) {
        const text = await sentence(locale, entry(action, type, { reason: 'manual' }));
        expect(text, action).toContain('Bar Alba');
        expect(text, action).not.toContain(action);
        expect(text, action).not.toMatch(/\{|\}|select/);
      }
    },
  );

  it('says why a menu stopped being shown, in English', async () => {
    const unlinked = (reason?: string) =>
      sentence('en', entry('project.site_menu_unlinked', 'project', reason ? { reason } : null));
    expect(await unlinked('manual')).toContain('stopped showing a menu on the website of Bar Alba');
    expect(await unlinked('manual')).not.toContain('because');
    expect(await unlinked('transfer')).toContain('because the project moved to another client');
    expect(await unlinked('menu_deleted')).toContain('because the menu was deleted');
    // No reason, or one a later release adds: the plain sentence, never a broken one.
    expect(await unlinked()).not.toContain('because');
    expect(await unlinked('something_new')).not.toContain('because');
  });

  it('says why a menu stopped being shown, in Spanish', async () => {
    const unlinked = (reason: string) =>
      sentence('es', entry('project.site_menu_unlinked', 'project', { reason }));
    expect(await unlinked('manual')).toContain('dejó de mostrar una carta en la web de Bar Alba');
    expect(await unlinked('manual')).not.toContain('porque');
    expect(await unlinked('transfer')).toContain('porque el proyecto pasó a otro cliente');
    expect(await unlinked('menu_deleted')).toContain('porque se borró la carta');
  });

  it('words a link, a move and a team edit in both languages', async () => {
    expect(await sentence('en', entry('project.site_menu_linked', 'project'))).toContain(
      'showed a menu of the Menu app on the website of Bar Alba',
    );
    expect(await sentence('es', entry('project.site_menu_linked', 'project'))).toContain(
      'mostró una carta de la app Carta en la web de Bar Alba',
    );
    expect(await sentence('en', entry('project.site_menu_migrated', 'project'))).toContain(
      'moved the old menu',
    );
    expect(await sentence('es', entry('project.site_menu_migration_issues', 'project'))).toContain(
      'necesita atención',
    );
    expect(await sentence('en', entry('menu.team_edit', 'menu'))).toContain(
      'edited the menu Bar Alba of a client',
    );
    expect(await sentence('es', entry('menu.team_edit', 'menu'))).toContain(
      'editó la carta Bar Alba de un cliente',
    );
  });
});

describe('the activity labels of Menu’s paid plan (architecture 4.20, 3e)', () => {
  const changed = (locale: 'en' | 'es', details: Record<string, unknown> | null) =>
    sentence(locale, entry('menu.plan_changed', 'menu', details));

  it('says whether it turned on or ended, in both languages', async () => {
    expect(await changed('en', { from: 'FREE', to: 'PAID' })).toContain(
      'turned on the Menu paid plan of Bar Alba',
    );
    expect(await changed('es', { from: 'FREE', to: 'PAID' })).toContain(
      'activó el plan de pago de Menu de Bar Alba',
    );
    expect(await changed('en', { from: 'PAID', to: 'FREE' })).toContain(
      'ended the Menu paid plan of Bar Alba',
    );
    expect(await changed('es', { from: 'PAID', to: 'FREE' })).toContain(
      'dio por terminado el plan de pago de Menu de Bar Alba',
    );
    // Without details: the plain sentence, never a broken one.
    expect(await changed('en', null)).toContain('changed the Menu plan of Bar Alba');
  });

  it('names the account that was deleted, which is logged without a name', async () => {
    const item = entry('menu.plan_changed', 'menu', { from: 'PAID', to: 'FREE' });
    item.target.label = null;
    expect(await sentence('en', item)).toContain('paid plan of a deleted account');
    expect(await sentence('es', item)).toContain('plan de pago de Menu de una cuenta borrada');
  });
});

const RUNNER_ACTIONS = [
  'cloud.runner_added',
  'cloud.runner_updated',
  'cloud.runner_untrusted',
  'cloud.runner_deleted',
  'cloud.test_app_started',
  'cloud.test_app_stopped',
];

describe("the activity labels of the apps' machines", () => {
  it.each(['en', 'es'] as const)('names every action in %s, never as unknown', async (locale) => {
    for (const action of RUNNER_ACTIONS) {
      const text = await sentence(locale, entry(action, 'cloud'));
      expect(text, action).toContain('Bar Alba');
      expect(text, action).not.toContain(action);
    }
  });
});
