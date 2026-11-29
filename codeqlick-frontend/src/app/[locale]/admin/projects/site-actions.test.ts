import { createTranslator } from 'use-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import type { SiteMenuMigration } from '@/lib/api/types';
import { ApiError } from '@/lib/api/errors';
import { migrateSiteMenuAction, setSiteMenuLinkAction, unlinkSiteMenuAction } from './site-actions';

const api = vi.hoisted(() => ({
  migrate: vi.fn(),
  link: vi.fn(),
  revalidated: [] as string[],
}));
vi.mock('next/cache', () => ({
  revalidatePath: (path: string) => api.revalidated.push(path),
}));
vi.mock('@/lib/api/managed-sites', () => ({
  adminMigrateSiteMenu: api.migrate,
  adminSetSiteMenuLink: api.link,
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async ({ locale, namespace }: { locale: 'en' | 'es'; namespace: string }) =>
    createTranslator({
      locale,
      messages: { en, es }[locale] as never,
      namespace: namespace as never,
    }),
}));

const idle = { status: 'idle' } as const;

function answer(result: SiteMenuMigration) {
  api.migrate.mockResolvedValueOnce(result);
}

beforeEach(() => {
  api.migrate.mockReset();
  api.link.mockReset();
  api.revalidated.length = 0;
});

describe('migrateSiteMenuAction (the admin "Move the old menu" button)', () => {
  it('says MIGRATED as a success and refreshes the website and the Menu app pages', async () => {
    answer({ result: 'MIGRATED', menuId: 'm1', issues: [] });
    const state = await migrateSiteMenuAction('en', 'p1', idle, new FormData());
    expect(api.migrate).toHaveBeenCalledWith('p1');
    expect(state).toEqual({
      status: 'success',
      message: 'The old menu is now a menu of the Menu app, linked to the website.',
    });
    expect(api.revalidated).toEqual(expect.arrayContaining(['/en/menu', '/es/menu', '/en/portal']));
  });

  it('says SKIPPED as a success too (nothing to move is not a failure), in Spanish', async () => {
    answer({ result: 'SKIPPED', issues: [] });
    const state = await migrateSiteMenuAction('es', 'p1', idle, new FormData());
    expect(state.status).toBe('success');
    expect(state.message).toMatch(/^Nada que pasar/);
  });

  it.each([
    [1, '1 problem stops the move: see the note.'],
    [3, '3 problems stop the move: see the note.'],
  ])('says NEEDS_ATTENTION as an error with the count of issues (%i)', async (count, text) => {
    answer({
      result: 'NEEDS_ATTENTION',
      issues: Array.from({ length: count }, (_, i) => ({
        path: `menu.p${i}`,
        message: 'too long',
      })),
    });
    const state = await migrateSiteMenuAction('en', 'p1', idle, new FormData());
    expect(state.status).toBe('error');
    expect(state.message).toBe(text);
    // Nothing moved: the pages still say the same.
    expect(api.revalidated.length).toBeGreaterThan(0);
  });

  it('turns an API failure into an error state, not a throw', async () => {
    api.migrate.mockRejectedValueOnce(new Error('boom'));
    const state = await migrateSiteMenuAction('en', 'p1', idle, new FormData());
    expect(state.status).toBe('error');
    expect(api.revalidated).toEqual([]);
  });
});

describe('setSiteMenuLinkAction and unlinkSiteMenuAction', () => {
  it('links the chosen menu', async () => {
    api.link.mockResolvedValue({});
    const choose = new FormData();
    choose.set('menuId', 'm9');
    expect(await setSiteMenuLinkAction('en', 'p1', idle, choose)).toEqual(idle);
    expect(api.link).toHaveBeenLastCalledWith('p1', 'm9');
  });

  it('never unlinks on an empty choice', async () => {
    const none = new FormData();
    none.set('menuId', '');
    const state = await setSiteMenuLinkAction('en', 'p1', idle, none);
    expect(state.status).toBe('error');
    expect(state.fieldErrors?.menuId).toBeTruthy();
    expect(api.link).not.toHaveBeenCalled();
  });

  it('unlinks only once the box is ticked', async () => {
    api.link.mockResolvedValue({});
    const unticked = await unlinkSiteMenuAction('en', 'p1', idle, new FormData());
    expect(unticked.status).toBe('error');
    expect(api.link).not.toHaveBeenCalled();
    const ticked = new FormData();
    ticked.set('confirm', 'on');
    expect(await unlinkSiteMenuAction('en', 'p1', idle, ticked)).toEqual(idle);
    expect(api.link).toHaveBeenCalledWith('p1', null);
  });

  it.each([
    [409, 'MENU_EXTRA_OFF', 'The menu extra is off'],
    [409, 'MENU_LINKED', 'Another website already shows this menu.'],
    [422, undefined, 'A menu in English cannot be shown'],
    [404, undefined, 'not one of the client'],
  ])('says %i %s in the team language', async (status, code, text) => {
    api.link.mockRejectedValueOnce(new ApiError(status, { title: 'x', code }));
    const form = new FormData();
    form.set('menuId', 'm9');
    const state = await setSiteMenuLinkAction('en', 'p1', idle, form);
    expect(state.status).toBe('error');
    expect(state.message).toContain(text);
    const es = await (async () => {
      api.link.mockRejectedValueOnce(new ApiError(status, { title: 'x', code }));
      return setSiteMenuLinkAction('es', 'p1', idle, form);
    })();
    expect(es.message).not.toBe(state.message);
  });
});
