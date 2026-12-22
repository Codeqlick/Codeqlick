// @vitest-environment happy-dom
import { redirect } from 'next/navigation';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MenuContent, MenuItem, MenuLimits, MenuView } from '@/lib/menu';
import { MenuEditor } from './MenuEditor';

const save = vi.hoisted(() => vi.fn());
const upload = vi.hoisted(() => vi.fn());
const uploadLogo = vi.hoisted(() => vi.fn());
const compress = vi.hoisted(() => vi.fn(async (file: File) => file));
const shrinkLogo = vi.hoisted(() => vi.fn(async (file: File) => file));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, ...props }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));
vi.mock('@/lib/compress-photo', () => ({ compressPhoto: compress, compressLogo: shrinkLogo }));
vi.mock('../../../actions', () => ({
  uploadMenuLogoAction: uploadLogo,
  uploadMenuPhotoAction: upload,
  saveMenuAction: save,
  checkSlugAction: vi.fn(async () => null),
}));
// The key stands for the text: the tests check which words show, not their wording.
vi.mock('next-intl', () => ({
  useLocale: () => 'es',
  useTranslations: () =>
    Object.assign(
      (key: string, values?: object) => (values ? `${key} ${JSON.stringify(values)}` : key),
      { rich: (key: string) => key },
    ),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const limits: MenuLimits = {
  menus: 1,
  categories: 20,
  itemsPerCategory: 60,
  photos: 20,
  showBadge: true,
};
const terms = { version: '2026-11-29', ask: true, href: null };

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  save.mockReset();
  upload.mockReset();
  uploadLogo.mockReset();
  compress.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

/** What a Server Action that redirects rejects with (creating a menu does it on success). */
function redirectError(): unknown {
  try {
    redirect('/es/menu/editar/m1?created=1');
  } catch (error) {
    return error;
  }
  throw new Error('redirect did not throw');
}

function fill(label: string, value: string) {
  const input = container.querySelector<HTMLInputElement>(`input[id="${label}"]`);
  if (!input) throw new Error(`no input ${label}`);
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function newMenu() {
  act(() =>
    root.render(
      <MenuEditor
        locale="es"
        menu={null}
        limits={limits}
        origin="https://menu.example"
        badgeHref="https://menu.example"
        terms={terms}
      />,
    ),
  );
  fill('menu-name', 'Bar Alba');
  act(() => container.querySelector<HTMLInputElement>('#menu-terms')?.click());
}

const submit = () =>
  act(async () => {
    container.querySelector<HTMLButtonElement>('button[type="submit"]')?.click();
  });

describe('saving from the editor', () => {
  it('lets the redirect of a created menu through: no "failed" notice, the error is rethrown', async () => {
    const error = redirectError();
    save.mockRejectedValue(error);
    newMenu();
    await expect(submit()).rejects.toBe(error);
    expect(container.textContent).not.toContain('failed');
  });

  it('says it failed for any other error and keeps what was typed', async () => {
    save.mockRejectedValue(new Error('network'));
    newMenu();
    await submit();
    expect(container.textContent).toContain('failed');
    expect(container.querySelector<HTMLInputElement>('#menu-name')?.value).toBe('Bar Alba');
  });
});

describe('the translations (architecture 4.20, 2a and 3d)', () => {
  /** Every translation written in every place. */
  const translated = (): MenuContent => ({
    en: { title: 'Menu' },
    fr: { title: 'La carte', intro: 'Bonjour' },
    de: { note: 'Danke' },
    categories: [
      {
        key: 'aaaaaaaa',
        name: 'Entrantes',
        en: { name: 'Starters' },
        fr: { name: 'Entrées' },
        de: { name: 'Vorspeisen' },
        items: [
          {
            key: 'bbbbbbbb',
            name: 'Pan',
            price: 'desde 3',
            allergens: ['eggs'],
            en: { name: 'Bread' },
            fr: { name: 'Pain', price: 'dès 3' },
            de: { name: 'Brot', description: 'Frisch' },
          },
          { key: 'cccccccc', name: 'Agua', de: { name: 'Wasser' } },
        ],
      },
    ],
  });

  const stored = (content: MenuContent, extra: Partial<MenuView> = {}): MenuView => ({
    id: '11111111-2222-4333-8444-555555555555',
    url: 'https://menu.example/bar-alba',
    slug: 'bar-alba',
    kind: 'MENU',
    businessName: 'Bar Alba',
    language: 'ES',
    currency: 'EUR',
    title: 'Carta',
    intro: 'Hola',
    address: '',
    openingNote: '',
    note: 'Gracias',
    enabled: true,
    indexable: true,
    suspended: false,
    suspendedReason: null,
    revision: 1,
    content,
    photoLimit: 20,
    showBadge: true,
    logo: null,
    accentColor: null,
    openingHours: null,
    redirects: [],
    site: null,
    termsVersion: '2026-11-29',
    termsAccepted: true,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...extra,
  });

  const open = (menu: MenuView) => {
    save.mockResolvedValue({ ok: true, menu });
    act(() =>
      root.render(
        <MenuEditor
          locale="es"
          menu={menu}
          limits={limits}
          origin="https://menu.example"
          badgeHref="https://menu.example"
          terms={{ ...terms, ask: false }}
        />,
      ),
    );
  };

  const tabs = () => [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  const openTab = (lang: string) =>
    act(() =>
      tabs()
        .find((tab) => tab.getAttribute('lang') === lang)
        ?.click(),
    );
  const field = (id: string) => container.querySelector<HTMLInputElement>(`input[id="${id}"]`);
  const type = (id: string, value: string) => act(() => fill(id, value));
  const sent = () => save.mock.calls[0]?.[1].content as MenuContent;
  const hint = () => tabs()[0]?.closest('[role="tablist"]')?.nextElementSibling?.textContent;
  const preview = () => container.querySelector('[data-panel="preview"]')!;

  it('has a tab for the menu’s language and each translation it can have', () => {
    open(stored(translated()));
    expect(tabs().map((tab) => tab.textContent)).toEqual([
      'Español',
      'English',
      'Français',
      'Deutsch',
    ]);
  });

  it('offers French and German on a menu in English', () => {
    open(stored({ categories: [{ name: 'Starters', items: [] }] }, { language: 'EN' }));
    expect(tabs().map((tab) => tab.textContent)).toEqual(['English', 'Français', 'Deutsch']);
    expect(tabs()[0]?.getAttribute('aria-selected')).toBe('true');
  });

  it('writes the twins of the tab’s language and leaves the others as they were', async () => {
    open(stored(translated()));
    openTab('fr');
    expect(field('menu-title-fr')?.value).toBe('La carte');
    type('menu-title-fr', 'Notre carte');
    type(container.querySelector<HTMLInputElement>('input[id$="-name-fr"]')!.id, 'Du pain');
    await submit();
    const expected = translated();
    expected.fr!.title = 'Notre carte';
    expected.categories[0]!.items[0]!.fr!.name = 'Du pain';
    expect(sent()).toEqual(expected);
  });

  it('never drops a translation it did not edit when the content is saved', async () => {
    open(stored(translated()));
    type(
      container.querySelector<HTMLInputElement>('input[id^="item-"][id$="-name"]')!.id,
      'Pan de pueblo',
    );
    await submit();
    const expected = translated();
    expected.categories[0]!.items[0]!.name = 'Pan de pueblo';
    expect(sent()).toEqual(expected);
  });

  it('moves an item with all its twins', async () => {
    open(stored(translated()));
    act(() =>
      container
        .querySelector<HTMLButtonElement>('button[aria-label^="moveDown"][aria-label*="Pan"]')
        ?.click(),
    );
    await submit();
    expect(sent().categories[0]?.items[1]).toEqual(translated().categories[0]?.items[0]);
  });

  it('removes only the English texts when asked', async () => {
    open(stored(translated()));
    const language = container.querySelector<HTMLSelectElement>('#menu-language')!;
    act(() => {
      language.value = 'EN';
      language.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const remove = [...container.querySelectorAll('button')].find(
      (button) => button.textContent === 'translation.removeEnglish',
    );
    act(() => remove?.click());
    await submit();
    expect(sent().en).toBeUndefined();
    expect(JSON.stringify(sent())).not.toContain('"en"');
    expect(sent().fr).toEqual(translated().fr);
    expect(sent().categories[0]?.de).toEqual({ name: 'Vorspeisen' });
    expect(sent().categories[0]?.items[0]?.fr).toEqual({ name: 'Pain', price: 'dès 3' });
  });

  it('counts only the started translations in the own tab, and its own in each', () => {
    open(stored({ categories: [{ name: 'Entrantes', items: [] }] }));
    expect(hint()).toBe('');
    openTab('de');
    expect(hint()).toContain('translation.missing {"count":4,"language":"de","original":"es"}');
    type('menu-title-de', 'Speisekarte');
    openTab('es');
    expect(hint()).toBe('translation.missing {"count":3,"language":"de","original":"es"}');
  });

  it('previews the tab’s language with its words and prices', () => {
    open(stored(translated()));
    openTab('de');
    expect(preview().querySelector('article')?.getAttribute('lang')).toBe('de');
    expect(preview().textContent).toContain('Vorspeisen');
    expect(preview().textContent).toContain('Enthält: Eier');
    openTab('fr');
    expect(preview().textContent).toContain('Contient : œufs');
    expect(preview().textContent).toContain('dès 3');
    // The preview has no switcher.
    expect(preview().querySelector('a[hreflang]')).toBeNull();
  });

  it('opens the tab of the first thing the save refused', async () => {
    open(stored(translated()));
    save.mockResolvedValue({
      ok: false,
      reason: 'invalid',
      errors: { 'fr.title': 'Links are not allowed in the texts.' },
    });
    type('menu-name', 'Bar Alba II');
    await submit();
    expect(field('menu-title-fr')?.getAttribute('aria-invalid')).toBe('true');
    expect(container.textContent).toContain('Links are not allowed in the texts.');
  });
});

describe('the items’ photos (architecture 4.20, 3a)', () => {
  const menuId = '11111111-2222-4333-8444-555555555555';
  const file = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.webp';
  const other = 'ffffffff-bbbb-4ccc-8ddd-eeeeeeeeeeee.webp';

  const stored = (items: MenuItem[], extra: Partial<MenuView> = {}): MenuView => ({
    id: menuId,
    url: 'https://menu.example/bar-alba',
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
    suspended: false,
    suspendedReason: null,
    revision: 1,
    content: { categories: [{ name: 'Entrantes', items }] },
    photoLimit: 20,
    showBadge: true,
    logo: null,
    accentColor: null,
    openingHours: null,
    redirects: [],
    site: null,
    termsVersion: '2026-11-29',
    termsAccepted: true,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...extra,
  });

  const open = (menu: MenuView) =>
    act(() =>
      root.render(
        <MenuEditor
          locale="es"
          menu={menu}
          limits={limits}
          origin="https://menu.example"
          badgeHref="https://menu.example"
          terms={{ ...terms, ask: false }}
        />,
      ),
    );

  /** The items' file inputs (the logo's is apart). */
  const inputs = () => [
    ...container.querySelectorAll<HTMLInputElement>('input[type="file"][id^="item-"]'),
  ];
  const label = (input: HTMLInputElement) =>
    container.querySelector(`label[for="${input.id}"]`)?.textContent;
  const button = (text: string) =>
    [...container.querySelectorAll('button')].find((b) => b.textContent?.startsWith(text));
  const count = () => container.querySelector('#menu-photo-count')?.textContent;
  /** The editor's thumbnails (the preview has its own images). */
  const thumbs = () => [...container.querySelectorAll<HTMLImageElement>('[data-panel="edit"] img')];
  const pick = (input: HTMLInputElement) =>
    act(async () => {
      Object.defineProperty(input, 'files', {
        configurable: true,
        value: [new File(['x'], 'a.jpg', { type: 'image/jpeg' })],
      });
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });

  it('has no photo controls before the menu is created, and says when there will be', () => {
    newMenu();
    expect(inputs()).toHaveLength(0);
    expect(container.textContent).toContain('afterCreate');
  });

  it('offers to add, or shows the thumbnail with change and remove, and counts', () => {
    open(stored([{ name: 'Croquetas', photo: file }, { name: 'Pan' }]));
    const [withPhoto, without] = inputs();
    expect(withPhoto?.accept).toBe('image/jpeg,image/png,image/webp');
    expect(withPhoto?.hasAttribute('capture')).toBe(false);
    expect(label(withPhoto!)).toBe('change — Croquetas');
    expect(label(without!)).toBe('add — Pan');
    expect(thumbs().map((img) => img.getAttribute('src'))).toEqual([
      `/menu-photo/${menuId}/${file}`,
    ]);
    expect(button('remove — Croquetas')).toBeDefined();
    expect(button('remove — Pan')).toBeUndefined();
    expect(count()).toBe('photo.count {"count":1,"limit":20}');
  });

  it('refuses only adding at the limit, hidden items counted, and says why', () => {
    open(
      stored([{ name: 'Croquetas', photo: file, hidden: true }, { name: 'Pan' }], {
        photoLimit: 1,
      }),
    );
    const [withPhoto, without] = inputs();
    expect(withPhoto?.disabled).toBe(false);
    expect(without?.disabled).toBe(true);
    expect(without?.getAttribute('aria-describedby')).toBe('menu-photo-count');
    expect(count()).toContain('photo.limitReached');

    act(() => button('remove — Croquetas')?.click());
    expect(inputs()[1]?.disabled).toBe(false);
    expect(thumbs()).toHaveLength(0);
    expect(count()).toBe('photo.count {"count":0,"limit":1}');
    expect(container.textContent).toContain('removed');
    expect(document.activeElement).toBe(inputs()[0]);
  });

  it('sends a picked photo at once, shows it and saves it with the item', async () => {
    upload.mockResolvedValue({ ok: true, photo: other });
    save.mockResolvedValue({
      ok: true,
      menu: stored([{ name: 'Pan', photo: other }], { revision: 2 }),
    });
    open(stored([{ name: 'Pan' }]));
    await pick(inputs()[0]!);
    expect(upload).toHaveBeenCalledWith('es', menuId, expect.any(FormData));
    expect(compress).toHaveBeenCalled();
    expect(thumbs()[0]?.getAttribute('src')).toBe(`/menu-photo/${menuId}/${other}`);
    expect(thumbs()[0]?.alt).toBe('alt {"name":"Pan"}');
    expect(container.textContent).toContain('added');
    expect(save).not.toHaveBeenCalled();

    await submit();
    expect(save.mock.calls[0]?.[1].content.categories[0].items[0].photo).toBe(other);
  });

  it('waits for the upload before saving, and says why one failed', async () => {
    let answer: (value: unknown) => void = () => undefined;
    upload.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    open(stored([{ name: 'Pan' }]));
    await pick(inputs()[0]!);
    const submitButton = container.querySelector<HTMLButtonElement>('button[type="submit"]');
    expect(container.textContent).toContain('uploading');
    expect(submitButton?.disabled).toBe(true);
    expect(inputs()[0]?.getAttribute('aria-disabled')).toBe('true');

    await act(async () => answer({ ok: false, message: 'storedLimit' }));
    expect(submitButton?.disabled).toBe(false);
    expect(container.textContent).toContain('storedLimit');
    expect(thumbs()).toHaveLength(0);
  });

  it('shows what the save refused on the item, and drops it when the photo changes', async () => {
    save.mockResolvedValue({
      ok: false,
      reason: 'invalid',
      errors: { 'categories.0.items.0.photo': 'Upload this photo again.' },
    });
    open(stored([{ name: 'Pan', photo: file }]));
    fill('menu-name', 'Bar Alba II');
    await submit();
    const input = inputs()[0]!;
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(container.textContent).toContain('Upload this photo again.');
    act(() => button('remove — Pan')?.click());
    expect(container.textContent).not.toContain('Upload this photo again.');
  });

  it('keeps the photo controls in the Spanish mode', () => {
    open(stored([{ name: 'Pan', photo: file }]));
    act(() => container.querySelector<HTMLButtonElement>('[role="tab"][lang="en"]')?.click());
    expect(inputs()).toHaveLength(0);
    expect(count()).toBeUndefined();
  });

  describe('over the photo limit, after losing the paid plan (architecture 4.20, 3e)', () => {
    const rows = (withPhoto: number, without: number): MenuItem[] => [
      ...Array.from({ length: withPhoto }, (_, i) => ({ name: `P${i}`, photo: file })),
      ...Array.from({ length: without }, (_, i) => ({ name: `S${i}` })),
    ];
    const open = (menu: MenuView, planOffered = false) =>
      act(() =>
        root.render(
          <MenuEditor
            locale="es"
            menu={menu}
            limits={limits}
            origin="https://menu.example"
            badgeHref="https://menu.example"
            planOffered={planOffered}
            terms={{ ...terms, ask: false }}
          />,
        ),
      );
    const planLink = () => container.querySelector<HTMLAnchorElement>('a[href="/menu/plan"]');

    it('says photos can be changed or removed, not added', () => {
      open(stored(rows(3, 1), { photoLimit: 2 }));
      expect(count()).toBe('photo.count {"count":3,"limit":2} · photo.overLimit');
      expect(count()).not.toContain('photo.limitReached');
      // Changing and removing still work; adding doesn't.
      expect(inputs()[0]?.disabled).toBe(false);
      expect(inputs()[3]?.disabled).toBe(true);
      expect(button('remove — P0')).toBeDefined();
    });

    it('caps at what the loaded menu had, as the API does: a removed photo can be put back', () => {
      open(stored(rows(3, 1), { photoLimit: 2 }));
      act(() => button('remove — P0')?.click());
      // Two left, the limit, and the loaded three are still allowed.
      expect(count()).toBe('photo.count {"count":2,"limit":2}');
      expect(inputs()[3]?.disabled).toBe(false);
    });

    it('takes the cap from what was last saved', async () => {
      save.mockResolvedValue({
        ok: true,
        menu: stored(rows(2, 2), { photoLimit: 2, revision: 2 }),
      });
      open(stored(rows(3, 1), { photoLimit: 2 }));
      fill('menu-name', 'Bar Alba II');
      await submit();
      expect(inputs()[3]?.disabled).toBe(true);
      expect(count()).toContain('photo.limitReached');
    });

    it('links the plan from the limit, in a new tab, only when it can be offered', () => {
      open(stored(rows(2, 1), { photoLimit: 2 }));
      expect(planLink()).toBeNull();
      act(() => root.unmount());
      root = createRoot(container);
      open(stored(rows(2, 1), { photoLimit: 2 }), true);
      expect(planLink()?.textContent).toContain('plan.see');
      expect(planLink()?.getAttribute('target')).toBe('_blank');
    });

    it('has no link to the plan below the limit', () => {
      open(stored(rows(1, 1), { photoLimit: 2 }), true);
      expect(planLink()).toBeNull();
    });

    it('links the plan from the menu limit of a save', async () => {
      save.mockResolvedValue({ ok: false, reason: 'limit', errors: {} });
      open(stored(rows(0, 1)), true);
      fill('menu-name', 'Bar Alba II');
      await submit();
      expect(planLink()?.textContent).toContain('plan.see');
    });
  });

  describe('the preview’s badge (architecture 4.20, 3e)', () => {
    const preview = () => container.querySelector('[data-panel="preview"]')?.textContent;

    it('follows the menu owner’s plan, not the viewer’s limits', () => {
      // The viewer's limits are free (badge); the menu's owner pays.
      open(stored([{ name: 'Pan' }], { showBadge: false }));
      expect(preview()).not.toContain('view.madeWith');
      act(() => root.unmount());
      root = createRoot(container);
      open(stored([{ name: 'Pan' }], { showBadge: true }));
      expect(preview()).toContain('view.madeWith');
    });
  });

  describe('the logo and the accent colour (architecture 4.20, 3b)', () => {
    const logo = 'cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee.webp';
    const logoInput = () => container.querySelector<HTMLInputElement>('#menu-logo');
    const colourField = () => container.querySelector<HTMLInputElement>('#menu-accent');
    const article = () => container.querySelector<HTMLElement>('[data-panel="preview"] article');
    const accent = () => article()?.style.getPropertyValue('--menu-accent');
    const card = () =>
      container.querySelector('[aria-labelledby="menu-appearance"]')?.textContent ?? '';
    const sent = () => save.mock.calls[0]?.[1].appearance;
    const removeLogo = () =>
      [...container.querySelectorAll<HTMLButtonElement>('#menu-logo ~ button')].find(
        (b) => b.textContent === 'remove',
      );
    const type = (value: string) => act(() => fill('menu-accent', value));

    it('is only on an existing menu, in the Spanish mode', () => {
      newMenu();
      expect(logoInput()).toBeNull();
      expect(colourField()).toBeNull();
      open(stored([{ name: 'Pan' }]));
      expect(logoInput()?.accept).toBe('image/jpeg,image/png,image/webp');
      expect(label(logoInput()!)).toBe('add');
      act(() => container.querySelector<HTMLButtonElement>('[role="tab"][lang="en"]')?.click());
      expect(logoInput()).toBeNull();
      expect(colourField()).toBeNull();
    });

    it('sends a picked logo at once, shows it in the preview and saves its name', async () => {
      uploadLogo.mockResolvedValue({ ok: true, logo });
      save.mockResolvedValue({
        ok: true,
        menu: stored([{ name: 'Pan' }], { revision: 2, logo }),
      });
      open(stored([{ name: 'Pan' }]));
      await pick(logoInput()!);
      expect(shrinkLogo).toHaveBeenCalled();
      expect(compress).not.toHaveBeenCalled();
      expect(uploadLogo).toHaveBeenCalledWith('es', menuId, expect.any(FormData));
      const src = `/menu-photo/${menuId}/${logo}`;
      expect(thumbs()[0]?.getAttribute('src')).toBe(src);
      expect(article()?.querySelector('header img')?.getAttribute('src')).toBe(src);
      expect(card()).toContain('added');
      expect(label(logoInput()!)).toBe('change');
      expect(save).not.toHaveBeenCalled();

      await submit();
      expect(sent()).toEqual({ logo });
      expect(save.mock.calls[0]?.[1].pauseOnly).toBe(false);
    });

    it('removes the logo with null and keeps the keyboard on the control', async () => {
      save.mockResolvedValue({ ok: true, menu: stored([{ name: 'Pan' }], { revision: 2 }) });
      open(stored([{ name: 'Pan' }], { logo }));
      act(() => removeLogo()?.click());
      expect(thumbs()).toHaveLength(0);
      expect(card()).toContain('removed');
      expect(document.activeElement).toBe(logoInput());
      await submit();
      expect(sent()).toEqual({ logo: null });
    });

    it('waits for the upload before saving, and says why one failed', async () => {
      let answer: (value: unknown) => void = () => undefined;
      uploadLogo.mockReturnValue(new Promise((resolve) => (answer = resolve)));
      open(stored([{ name: 'Pan' }]));
      await pick(logoInput()!);
      const submitButton = container.querySelector<HTMLButtonElement>('button[type="submit"]');
      expect(submitButton?.disabled).toBe(true);
      expect(logoInput()?.getAttribute('aria-disabled')).toBe('true');
      await act(async () => answer({ ok: false, message: 'storedLimit' }));
      expect(submitButton?.disabled).toBe(false);
      expect(card()).toContain('storedLimit');
      expect(thumbs()).toHaveLength(0);
    });

    it('previews and saves a readable colour, in lowercase', async () => {
      save.mockResolvedValue({
        ok: true,
        menu: stored([{ name: 'Pan' }], { revision: 2, accentColor: '#0a6b4f' }),
      });
      open(stored([{ name: 'Pan' }]));
      expect(accent()).toBeFalsy();
      type('#0A6B4F');
      expect(accent()).toBe('#0a6b4f');
      expect(container.querySelector<HTMLInputElement>('input[type="color"]')?.value).toBe(
        '#0a6b4f',
      );
      expect(card()).toContain('contrastOk');
      await submit();
      expect(sent()).toEqual({ accentColor: '#0a6b4f' });
    });

    it('says why a light colour fails, with its ratio, and does not save it', async () => {
      open(stored([{ name: 'Pan' }]));
      type('#777777');
      expect(accent()).toBeFalsy();
      expect(colourField()?.getAttribute('aria-invalid')).toBe('true');
      expect(card()).toContain('darkerColour');
      expect(card()).toContain('contrastLow {"ratio":"4,47"}');
      await submit();
      expect(save).not.toHaveBeenCalled();
    });

    it('does not call a half-typed colour wrong until the field is left or saved', async () => {
      open(stored([{ name: 'Pan' }]));
      type('#0a6');
      expect(colourField()?.getAttribute('aria-invalid')).toBeNull();
      await submit();
      expect(save).not.toHaveBeenCalled();
      expect(colourField()?.getAttribute('aria-invalid')).toBe('true');
      type('red');
      expect(card()).toContain('colourFormat');
    });

    it('goes back to the default colour with null', async () => {
      save.mockResolvedValue({ ok: true, menu: stored([{ name: 'Pan' }], { revision: 2 }) });
      open(stored([{ name: 'Pan' }], { accentColor: '#0a6b4f' }));
      expect(accent()).toBe('#0a6b4f');
      act(() => button('useDefault')?.click());
      expect(colourField()?.value).toBe('');
      expect(accent()).toBeFalsy();
      expect(button('useDefault')).toBeUndefined();
      expect(document.activeElement).toBe(colourField());
      await submit();
      expect(sent()).toEqual({ accentColor: null });
    });

    it('sends neither when another thing changed, and shows what the save refused', async () => {
      save.mockResolvedValue({
        ok: false,
        reason: 'invalid',
        errors: { logo: 'logoAgain' },
      });
      open(stored([{ name: 'Pan' }], { logo, accentColor: '#0a6b4f' }));
      fill('menu-name', 'Bar Alba II');
      await submit();
      expect(sent()).toBeUndefined();
      expect(logoInput()?.getAttribute('aria-invalid')).toBe('true');
      expect(card()).toContain('logoAgain');
      act(() => removeLogo()?.click());
      expect(card()).not.toContain('logoAgain');
    });
  });

  describe('the opening hours (architecture 4.20, 3c)', () => {
    const none = { mon: [], tue: [], wed: [], thu: [], fri: [], sat: [], sun: [] };
    const lunch = { start: '13:00', end: '16:00' };
    const night = { start: '20:00', end: '02:00' };
    const field = (day: string) => container.querySelector<HTMLInputElement>(`#menu-hours-${day}`);
    const card = () => container.querySelector('[aria-labelledby="menu-hours"]')?.textContent ?? '';
    const preview = () => container.querySelector('[data-panel="preview"] dl')?.textContent ?? null;
    const type = (day: string, value: string) => act(() => fill(`menu-hours-${day}`, value));
    const sent = () => save.mock.calls[0]?.[1];

    it('is not there before the menu is created', () => {
      newMenu();
      expect(field('mon')).toBeNull();
    });

    it('has one field a day, in the Spanish mode', () => {
      open(stored([{ name: 'Pan' }], { openingHours: { ...none, sat: [lunch, night] } }));
      expect(field('sat')?.value).toBe('13:00-16:00, 20:00-02:00');
      expect(field('sun')?.value).toBe('');
      expect(field('mon')?.labels?.[0]?.textContent).toBe('mon');
      expect(card()).not.toContain('linked');
      act(() => container.querySelector<HTMLButtonElement>('[role="tab"][lang="en"]')?.click());
      expect(field('mon')).toBeNull();
    });

    it('shows what is typed in the preview and saves the seven days', async () => {
      const openingHours = { ...none, fri: [night] };
      save.mockResolvedValue({
        ok: true,
        menu: stored([{ name: 'Pan' }], { revision: 2, openingHours }),
      });
      open(stored([{ name: 'Pan' }]));
      expect(preview()).toBeNull();
      type('fri', '20:00-02:00');
      expect(preview()).toContain('20:00-02:00');
      // Half-typed: the preview keeps the last hours it could read.
      type('fri', '20:00-0');
      expect(preview()).toContain('20:00-02:00');
      type('fri', '20:00-02:00');
      await submit();
      expect(sent().openingHours).toEqual(openingHours);
      expect(container.textContent).not.toContain('unsaved');
    });

    it('removes them with null when every day is emptied', async () => {
      save.mockResolvedValue({ ok: true, menu: stored([{ name: 'Pan' }], { revision: 2 }) });
      open(stored([{ name: 'Pan' }], { openingHours: { ...none, mon: [lunch] } }));
      type('mon', '');
      await submit();
      expect(sent().openingHours).toBeNull();
      expect(preview()).toBeNull();
    });

    it('sends nothing when they are as loaded, whatever order the days came in', async () => {
      save.mockResolvedValue({ ok: true, menu: stored([{ name: 'Pan' }], { revision: 2 }) });
      const { mon: _mon, ...rest } = none;
      open(stored([{ name: 'Pan' }], { openingHours: { ...rest, mon: [lunch] } }));
      fill('menu-name', 'Bar Alba II');
      await submit();
      expect(sent().openingHours).toBeUndefined();
    });

    it('says what is wrong with a day and does not save it', async () => {
      open(stored([{ name: 'Pan' }]));
      type('mon', '13:00-17:00, 16:00-20:00');
      type('tue', '09:00-10:00, 11:00-12:00, 13:00-14:00');
      type('wed', '10:00-10:00');
      await submit();
      expect(save).not.toHaveBeenCalled();
      expect(field('mon')?.getAttribute('aria-invalid')).toBe('true');
      for (const problem of ['hours.overlap', 'hours.tooMany', 'hours.format']) {
        expect(container.textContent).toContain(problem);
      }
    });

    it('shows what the save refused on its day', async () => {
      save.mockResolvedValue({
        ok: false,
        reason: 'invalid',
        errors: { 'openingHours.mon': 'refused' },
      });
      open(stored([{ name: 'Pan' }]));
      type('mon', '13:00-16:00');
      await submit();
      expect(card()).toContain('refused');
      type('mon', '13:00-15:00');
      expect(card()).not.toContain('refused');
    });
  });
});
