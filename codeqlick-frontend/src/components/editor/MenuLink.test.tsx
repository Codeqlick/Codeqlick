// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SiteMenu } from '@/lib/api/types';
import { MenuLinkBlock, menuLinkState } from './MenuLink';

const action = vi.hoisted(() => vi.fn());
vi.mock('@/app/[locale]/portal/projects/[id]/site/editor/actions', () => ({
  setMenuLinkAction: action,
}));
// The key stands for the text: the tests check which words show, not their wording.
vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const link = {
  id: 'menu-1',
  slug: 'bar-alba',
  businessName: 'Bar Alba',
  enabled: true,
  suspended: false,
  hasEnglish: true,
  updatedAt: '2026-11-29T10:00:00.000Z',
};
const base: SiteMenu = {
  enabled: true,
  published: true,
  legacy: false,
  updating: false,
  link: null,
  available: [],
};

describe('the state of the linked menu', () => {
  it('has none without a link', () => {
    expect(menuLinkState(base)).toBeNull();
  });

  it('says suspended, then paused, before anything else', () => {
    expect(menuLinkState({ ...base, link: { ...link, suspended: true }, updating: true })).toBe(
      'suspended',
    );
    expect(menuLinkState({ ...base, link: { ...link, enabled: false } })).toBe('paused');
  });

  it('says updating while a build is due or the site has no /carta yet', () => {
    expect(menuLinkState({ ...base, link, updating: true })).toBe('updating');
    expect(menuLinkState({ ...base, link, published: false })).toBe('updating');
    expect(menuLinkState({ ...base, link })).toBe('shown');
  });
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  action.mockReset();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function show(menu: SiteMenu, extra: { english?: boolean; onChanged?: () => void } = {}) {
  act(() => {
    root.render(
      <MenuLinkBlock
        locale="es"
        projectId="p1"
        menu={menu}
        english={extra.english ?? false}
        menuAppUrl="https://menu.example/es/editar"
        busy={false}
        onChanged={extra.onChanged ?? (() => undefined)}
        onReload={() => undefined}
      />,
    );
  });
}

const flush = () => act(async () => {});
const button = (label: string) =>
  [...container.querySelectorAll('button')].find((b) => b.textContent === label);

describe('the Carta part with a linked menu', () => {
  it('shows the menu, its state and the way to edit it in the app, in a new tab', () => {
    show({ ...base, link, updating: true });
    expect(container.textContent).toContain('Bar Alba');
    expect(container.textContent).toContain('state.updating');
    expect(container.querySelector('output')?.textContent).toBe('updating');
    const edit = container.querySelector<HTMLAnchorElement>('a[href$="/menu-1"]');
    expect(edit?.href).toBe('https://menu.example/es/editar/menu-1');
    expect(edit?.target).toBe('_blank');
    expect(edit?.rel).toContain('noopener');
  });

  it('names a menu without English texts only when the site has an English version', () => {
    show({ ...base, link: { ...link, hasEnglish: false } }, { english: true });
    expect(container.textContent).toContain('noEnglish');
    show({ ...base, link: { ...link, hasEnglish: false } }, { english: false });
    expect(container.textContent).not.toContain('noEnglish');
  });

  it('unlinks after the person confirms, and not when they decline', async () => {
    action.mockResolvedValue({ ok: true });
    const onChanged = vi.fn();
    show({ ...base, link }, { onChanged });
    vi.stubGlobal(
      'confirm',
      vi.fn(() => false),
    );
    await act(async () => button('stop')?.click());
    expect(action).not.toHaveBeenCalled();
    vi.stubGlobal(
      'confirm',
      vi.fn(() => true),
    );
    await act(async () => button('stop')?.click());
    await flush();
    expect(action).toHaveBeenCalledWith('es', 'p1', null);
    expect(onChanged).toHaveBeenCalledTimes(1);
  });
});

describe('the Carta part without a linked menu', () => {
  it('offers the account menus and links the chosen one', async () => {
    action.mockResolvedValue({ ok: true });
    const onChanged = vi.fn();
    show(
      {
        ...base,
        available: [
          { id: 'a', slug: 'bar-alba', businessName: 'Bar Alba', language: 'ES' },
          { id: 'b', slug: 'cafe-sol', businessName: 'Café Sol', language: 'ES' },
        ],
      },
      { onChanged },
    );
    const select = container.querySelector('select') as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual(['a', 'b']);
    expect(container.querySelector(`label[for="${select.id}"]`)).not.toBeNull();
    await act(async () => {
      select.value = 'b';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await act(async () => button('show')?.click());
    await flush();
    expect(action).toHaveBeenCalledWith('es', 'p1', 'b');
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it('says what went wrong and does not reload when the link is refused', async () => {
    action.mockResolvedValue({ ok: false, reason: 'taken' });
    const onChanged = vi.fn();
    show(
      {
        ...base,
        available: [{ id: 'a', slug: 'bar-alba', businessName: 'Bar Alba', language: 'ES' }],
      },
      { onChanged },
    );
    await act(async () => button('show')?.click());
    await flush();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('errors.taken');
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('offers to create one in the app when there is none', () => {
    show(base);
    expect(container.querySelector('select')).toBeNull();
    const create = container.querySelector<HTMLAnchorElement>('a[href$="/nueva"]');
    expect(create?.href).toBe('https://menu.example/es/editar/nueva');
    expect(create?.target).toBe('_blank');
  });
});
