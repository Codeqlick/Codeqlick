import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import type { MenuSettings } from '@/lib/menu';
import {
  menuBillingAction,
  saveMenuAction,
  toggleMenuAction,
  uploadMenuLogoAction,
  uploadMenuPhotoAction,
  type SaveMenuInput,
} from './actions';

const api = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  get: vi.fn(),
  list: vi.fn(),
  upload: vi.fn(),
  uploadLogo: vi.fn(),
  planLink: vi.fn(),
}));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`);
  },
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string) => key,
}));
vi.mock('@/lib/webapp-request', () => ({ appPath: async (path: string) => path }));
vi.mock('@/lib/api/menus', () => ({
  createMenu: api.create,
  updateMenuSettings: api.update,
  getMenu: api.get,
  listMenus: api.list,
  checkMenuSlug: vi.fn(),
  deleteMenu: vi.fn(),
  reportMenu: vi.fn(),
  setMenuItemFlags: vi.fn(),
  uploadMenuPhoto: api.upload,
  uploadMenuLogo: api.uploadLogo,
  menuPlanLink: api.planLink,
}));

const settings: MenuSettings = {
  slug: 'bar-alba',
  kind: 'MENU',
  businessName: 'Bar Alba',
  language: 'ES',
  currency: 'EUR',
  title: 'Carta',
  intro: '',
  address: '',
  openingNote: '',
  note: '',
  enabled: true,
  indexable: true,
};
const content = { categories: [{ name: 'Entrantes', items: [{ name: 'Croquetas' }] }] };
const input = (extra: Partial<SaveMenuInput> = {}): SaveMenuInput => ({
  id: null,
  revision: 0,
  settings,
  content,
  changed: { settings: true, content: true },
  ...extra,
});
const saved: Record<string, unknown> = {
  ...settings,
  id: 'm1',
  revision: 2,
  redirects: [],
};
const refused = (code: string) => new ApiError(409, { title: 'Conflict', code });

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
});

describe('saveMenuAction and the terms of Menu (decision 149)', () => {
  it('sends the acceptance and the version with a new menu', async () => {
    api.create.mockResolvedValue({ ...saved, id: 'm1' });
    await expect(
      saveMenuAction('es', input({ terms: { accepted: true, version: '2026-11-29' } })),
    ).rejects.toThrow('redirect:/es/menu/editar/m1?created=1');
    expect(api.create).toHaveBeenCalledWith(
      expect.objectContaining({ acceptTerms: true, termsVersion: '2026-11-29' }),
    );
  });

  it('sends nothing about the terms while the box is unticked', async () => {
    api.update.mockResolvedValue(saved);
    await saveMenuAction(
      'es',
      input({ id: 'm1', revision: 1, terms: { accepted: false, version: 'v' } }),
    );
    const body = api.update.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(body).not.toHaveProperty('acceptTerms');
    expect(body).not.toHaveProperty('termsVersion');
  });

  it('saves the acceptance alone when nothing else changed', async () => {
    api.update.mockResolvedValue(saved);
    const result = await saveMenuAction(
      'es',
      input({
        id: 'm1',
        revision: 1,
        changed: { settings: false, content: false },
        terms: { accepted: true, version: '2026-11-29' },
      }),
    );
    expect(result.ok).toBe(true);
    expect(api.update).toHaveBeenCalledWith(
      'm1',
      expect.objectContaining({ acceptTerms: true, termsVersion: '2026-11-29', revision: 1 }),
    );
    expect(api.get).not.toHaveBeenCalled();
  });

  it('sends a pause alone, without the rest of the settings, so the terms are not asked', async () => {
    api.update.mockResolvedValue(saved);
    await saveMenuAction(
      'es',
      input({
        id: 'm1',
        revision: 4,
        pauseOnly: true,
        settings: { ...settings, enabled: false },
        changed: { settings: true, content: false },
        terms: { accepted: false, version: 'v' },
      }),
    );
    expect(api.update).toHaveBeenCalledWith('m1', { revision: 4, enabled: false });
  });

  it('does not send a pause alone when the terms are being accepted in the same save', async () => {
    api.update.mockResolvedValue(saved);
    await saveMenuAction(
      'es',
      input({
        id: 'm1',
        revision: 4,
        pauseOnly: true,
        settings: { ...settings, enabled: false },
        changed: { settings: true, content: false },
        terms: { accepted: true, version: 'v' },
      }),
    );
    expect(api.update).toHaveBeenCalledWith(
      'm1',
      expect.objectContaining({ acceptTerms: true, termsVersion: 'v', revision: 4 }),
    );
  });

  it('answers termsRequired for MENU_TERMS_REQUIRED', async () => {
    api.update.mockRejectedValue(refused('MENU_TERMS_REQUIRED'));
    const result = await saveMenuAction('es', input({ id: 'm1', revision: 1 }));
    expect(result).toEqual({ ok: false, reason: 'termsRequired', errors: {} });
  });

  it('answers termsChanged with the current version for MENU_TERMS_CHANGED', async () => {
    api.update.mockRejectedValue(refused('MENU_TERMS_CHANGED'));
    api.list.mockResolvedValue({ items: [], limits: {}, termsVersion: '2027-01-01' });
    const result = await saveMenuAction('es', input({ id: 'm1', revision: 1 }));
    expect(result).toEqual({
      ok: false,
      reason: 'termsChanged',
      errors: {},
      termsVersion: '2027-01-01',
    });
  });

  it('still answers termsChanged when the current version cannot be read', async () => {
    api.create.mockRejectedValue(refused('MENU_TERMS_CHANGED'));
    api.list.mockRejectedValue(new Error('down'));
    const result = await saveMenuAction('es', input());
    expect(result).toEqual({ ok: false, reason: 'termsChanged', errors: {} });
  });

  it('keeps a taken slug (409 without a code) as a slug error', async () => {
    api.update.mockRejectedValue(new ApiError(409, { title: 'Conflict' }));
    const result = await saveMenuAction('es', input({ id: 'm1', revision: 1 }));
    expect(result).toMatchObject({
      ok: false,
      reason: 'invalid',
      errors: { slug: 'issues.taken' },
    });
  });
});

describe('saveMenuAction and the opening hours (architecture 4.20, 3c)', () => {
  const save = (extra: Partial<SaveMenuInput>) =>
    saveMenuAction(
      'es',
      input({ id: 'm1', revision: 1, changed: { settings: false, content: false }, ...extra }),
    );
  const body = () => api.update.mock.calls[0]?.[1] as Record<string, unknown>;
  const openingHours = { mon: [], tue: [], wed: [], thu: [], fri: [], sat: [], sun: [] };

  it('sends them when they changed, null to remove them', async () => {
    api.update.mockResolvedValue(saved);
    await save({ openingHours });
    expect(body()).toMatchObject({ revision: 1, openingHours });
    api.update.mockClear();
    await save({ openingHours: null });
    expect(body().openingHours).toBeNull();
  });

  it('leaves them out when they did not change', async () => {
    api.update.mockResolvedValue(saved);
    await save({ changed: { settings: true, content: false } });
    expect(body()).not.toHaveProperty('openingHours');
  });

  it('says in the person’s language what the API refused in a day', async () => {
    api.update.mockRejectedValue(
      new ApiError(422, {
        title: 'Unprocessable Entity',
        errors: [{ path: 'openingHours.mon', message: 'The time ranges of a day overlap' }],
      }),
    );
    expect(await save({ openingHours })).toEqual({
      ok: false,
      reason: 'invalid',
      errors: { 'openingHours.mon': 'issues.hours' },
    });
  });
});

describe('toggleMenuAction (the pause and resume switch of the list)', () => {
  const form = (enabled: 'on' | 'off') => {
    const data = new FormData();
    data.set('locale', 'es');
    data.set('id', 'm1');
    data.set('enabled', enabled);
    return data;
  };

  it('puts the menu online again and goes to the clean list (no old message stays)', async () => {
    api.get.mockResolvedValue({ id: 'm1', slug: 'bar-alba', revision: 3, site: null });
    api.update.mockResolvedValue(saved);
    await expect(toggleMenuAction(form('on'))).rejects.toThrow(/^redirect:\/es\/menu$/);
    expect(api.update).toHaveBeenCalledWith('m1', { enabled: true, revision: 3 });
  });

  it('sends the owner to the editor when the terms are needed to resume', async () => {
    api.get.mockResolvedValue({ id: 'm1', slug: 'bar-alba', revision: 3, site: null });
    api.update.mockRejectedValue(refused('MENU_TERMS_REQUIRED'));
    await expect(toggleMenuAction(form('on'))).rejects.toThrow(
      'redirect:/es/menu/editar/m1?terms=1',
    );
  });

  it('says so on the list for any other failure, instead of failing silently', async () => {
    api.get.mockResolvedValue({ id: 'm1', slug: 'bar-alba', revision: 3, site: null });
    api.update.mockRejectedValue(new ApiError(500, { title: 'Server error' }));
    await expect(toggleMenuAction(form('off'))).rejects.toThrow('redirect:/es/menu?error=toggle');
  });
});

describe('uploadMenuPhotoAction (architecture 4.20, 3a)', () => {
  const photo = (bytes = 10) => {
    const form = new FormData();
    form.set('file', new File([new Uint8Array(bytes)], 'photo.jpg', { type: 'image/jpeg' }));
    return form;
  };

  it('answers with the stored file’s name', async () => {
    api.upload.mockResolvedValue({ photo: 'a.webp' });
    await expect(uploadMenuPhotoAction('es', 'm1', photo())).resolves.toEqual({
      ok: true,
      photo: 'a.webp',
    });
    expect(api.upload).toHaveBeenCalledWith('m1', expect.any(File));
  });

  it('sends nothing without a file or above the size', async () => {
    await expect(uploadMenuPhotoAction('es', 'm1', new FormData())).resolves.toEqual({
      ok: false,
      message: 'notImage',
    });
    await expect(uploadMenuPhotoAction('es', 'm1', photo(5 * 1024 * 1024 + 1))).resolves.toEqual({
      ok: false,
      message: 'tooBig',
    });
    expect(api.upload).not.toHaveBeenCalled();
  });

  it.each([
    [400, undefined, 'notImage'],
    [401, undefined, 'failed'],
    [404, undefined, 'notFound'],
    [409, 'MENU_PHOTO_LIMIT', 'storedLimit'],
    [413, undefined, 'tooBig'],
    [429, undefined, 'rateLimited'],
    [503, undefined, 'failed'],
  ])('says what a %i means, without redirecting', async (status, code, message) => {
    api.upload.mockRejectedValue(new ApiError(status, { title: 'x', code }));
    await expect(uploadMenuPhotoAction('es', 'm1', photo())).resolves.toEqual({
      ok: false,
      message,
    });
  });
});

describe('the logo and accent colour (architecture 4.20, 3b)', () => {
  const unchanged = { settings: false, content: false };

  it('sends what changed with the save, null included, and nothing else of it', async () => {
    api.update.mockResolvedValue(saved);
    await saveMenuAction(
      'es',
      input({ id: 'm1', revision: 1, changed: unchanged, appearance: { logo: null } }),
    );
    expect(api.update).toHaveBeenCalledWith('m1', expect.objectContaining({ logo: null }));
    expect(api.update.mock.calls[0]?.[1]).not.toHaveProperty('accentColor');
    expect(api.get).not.toHaveBeenCalled();
  });

  it('is never sent as a pause alone', async () => {
    api.update.mockResolvedValue(saved);
    await saveMenuAction(
      'es',
      input({ id: 'm1', pauseOnly: true, appearance: { accentColor: '#0a6b4f' } }),
    );
    expect(api.update.mock.calls[0]?.[1]).toMatchObject({
      accentColor: '#0a6b4f',
      slug: 'bar-alba',
    });
  });

  it('is not sent when creating a menu', async () => {
    api.create.mockResolvedValue(saved);
    await expect(
      saveMenuAction('es', input({ appearance: { accentColor: '#0a6b4f' } })),
    ).rejects.toThrow('redirect:');
    expect(api.create.mock.calls[0]?.[0]).not.toHaveProperty('accentColor');
  });

  const png = () => {
    const form = new FormData();
    form.set('file', new File(['x'], 'logo.png', { type: 'image/png' }));
    return form;
  };

  it('answers with the stored logo’s name', async () => {
    api.uploadLogo.mockResolvedValue({ logo: 'a.webp' });
    await expect(uploadMenuLogoAction('es', 'm1', png())).resolves.toEqual({
      ok: true,
      logo: 'a.webp',
    });
    expect(api.uploadLogo).toHaveBeenCalledWith('m1', expect.any(File));
  });

  it('says what a refusal means, without redirecting', async () => {
    api.uploadLogo.mockRejectedValue(new ApiError(409, { title: 'x', code: 'MENU_PHOTO_LIMIT' }));
    await expect(uploadMenuLogoAction('es', 'm1', png())).resolves.toEqual({
      ok: false,
      message: 'storedLimit',
    });
  });
});

describe('saveMenuAction and the translations (architecture 4.20, 3d)', () => {
  it('sends French and German on with the content, untouched', async () => {
    api.update.mockResolvedValue(saved);
    const translated = {
      fr: { title: 'La carte' },
      de: { note: 'Danke' },
      categories: [
        {
          name: 'Entrantes',
          fr: { name: 'Entrées' },
          items: [{ name: 'Croquetas', de: { name: 'Kroketten' } }],
        },
      ],
    };
    await saveMenuAction('es', input({ id: 'm1', revision: 1, content: translated }));
    expect(api.update.mock.calls[0]?.[1]).toMatchObject({ content: translated });
  });
});

describe('menuBillingAction (architecture 4.20, 3e)', () => {
  const form = (kind: string, locale = 'es') => {
    const data = new FormData();
    data.set('kind', kind);
    data.set('locale', locale);
    return data;
  };

  it.each(['checkout', 'portal'])('sends the person to Stripe’s %s', async (kind) => {
    api.planLink.mockResolvedValue({ url: `https://${kind}.stripe.com/x` });
    await expect(menuBillingAction(form(kind))).rejects.toThrow(
      `redirect:https://${kind}.stripe.com/x`,
    );
    expect(api.planLink).toHaveBeenCalledWith(kind, 'es');
  });

  it('comes back to the plan page with the error when Stripe does not open', async () => {
    api.planLink.mockRejectedValue(new ApiError(503, { title: 'Service Unavailable' }));
    await expect(menuBillingAction(form('checkout', 'en'))).rejects.toThrow(
      'redirect:/en/menu/plan?billing=error',
    );
  });

  it('comes back without an error when the plan is already on', async () => {
    api.planLink.mockRejectedValue(refused('MENU_PLAN_ON'));
    await expect(menuBillingAction(form('checkout'))).rejects.toThrow(
      /redirect:\/es\/menu\/plan\?billing=open$/,
    );
  });
});
