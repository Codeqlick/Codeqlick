// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { redirect } from 'next/navigation';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SiteMenu } from '@/lib/api/types';
import { siteMenuState } from '@/lib/site-menu';
import { MenuLinkBlock, POLL_EVERY_MS, POLL_FOR_MS } from './MenuLink';

const action = vi.hoisted(() => vi.fn());
const read = vi.hoisted(() => vi.fn());
vi.mock('@/app/[locale]/portal/projects/[id]/site/editor/actions', () => ({
  setMenuLinkAction: action,
  getMenuStateAction: read,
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
  failed: false,
  visible: true,
  link: null,
  available: [],
};
const only = { id: 'a', slug: 'bar-alba', businessName: 'Bar Alba', language: 'ES' as const };

describe('the state of the linked menu', () => {
  it('has none without a link, unless a build is due or failed (the page is losing /carta)', () => {
    expect(siteMenuState(base)).toBeNull();
    expect(siteMenuState({ ...base, updating: true })).toBe('updating');
    expect(siteMenuState({ ...base, updating: true, failed: true })).toBe('failed');
  });

  it('puts what blocks the page first: extra off, suspended, paused, nothing to show', () => {
    const linked = { ...base, link, updating: true, failed: true };
    expect(siteMenuState({ ...linked, enabled: false })).toBe('extraOff');
    expect(siteMenuState({ ...linked, link: { ...link, suspended: true } })).toBe('suspended');
    expect(siteMenuState({ ...linked, link: { ...link, enabled: false } })).toBe('paused');
    expect(siteMenuState({ ...linked, visible: false })).toBe('empty');
  });

  it('says failed, then updating only while a build is due', () => {
    expect(siteMenuState({ ...base, link, failed: true, updating: true })).toBe('failed');
    expect(siteMenuState({ ...base, link, updating: true })).toBe('updating');
    expect(siteMenuState({ ...base, link })).toBe('shown');
  });
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  action.mockReset();
  read.mockReset();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

type Handlers = {
  english?: boolean;
  onChanged?: (menu: SiteMenu) => void;
  onReload?: () => void;
  onState?: (menu: SiteMenu) => void;
};

function view(menu: SiteMenu, extra: Handlers = {}) {
  return (
    <MenuLinkBlock
      locale="es"
      projectId="p1"
      menu={menu}
      english={extra.english ?? false}
      menuAppUrl="https://menu.example/es/editar"
      busy={false}
      onChanged={extra.onChanged ?? (() => undefined)}
      onReload={extra.onReload ?? (() => undefined)}
      onState={extra.onState ?? (() => undefined)}
    />
  );
}

function show(menu: SiteMenu, extra: Handlers = {}) {
  act(() => root.render(view(menu, extra)));
}

const flush = () => act(async () => {});
const button = (label: string) =>
  [...container.querySelectorAll('button')].find((b) => b.textContent === label);
const live = () => container.querySelector('output')?.textContent;

describe('the Carta part with a linked menu', () => {
  it('shows the menu, its state and the way to edit it in the app, in a new tab', () => {
    show({ ...base, link, updating: true });
    expect(container.textContent).toContain('Bar Alba');
    expect(container.textContent).toContain('state.updating');
    expect(live()).toBe('updating');
    const edit = container.querySelector<HTMLAnchorElement>('a[href$="/menu-1"]');
    expect(edit?.href).toBe('https://menu.example/es/editar/menu-1');
    expect(edit?.target).toBe('_blank');
    expect(edit?.rel).toContain('noopener');
    expect(edit?.textContent).toContain('newTab');
  });

  it('names nothing-to-show and a failed update, and says updating only while updating', () => {
    show({ ...base, link, visible: false });
    expect(container.textContent).toContain('emptyNote');
    expect(live()).toBe('');
    show({ ...base, link, failed: true, updating: true });
    expect(container.textContent).toContain('failedNote');
    expect(container.textContent).not.toContain('state.updating');
    expect(live()).toBe('state.failed');
  });

  it('names a menu without English texts only when the site has an English version', () => {
    show({ ...base, link: { ...link, hasEnglish: false } }, { english: true });
    expect(container.textContent).toContain('noEnglish');
    show({ ...base, link: { ...link, hasEnglish: false } }, { english: false });
    expect(container.textContent).not.toContain('noEnglish');
  });

  it('unlinks after the person confirms, and not when they decline', async () => {
    const after = { ...base, available: [only] };
    action.mockResolvedValue({ ok: true, menu: after });
    const onChanged = vi.fn();
    show({ ...base, link, updating: true }, { onChanged });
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
    expect(onChanged).toHaveBeenCalledWith(after);
    expect(live()).toBe('done.stopped');
  });

  it('says what it is doing while it unlinks, on the button and in the live region', async () => {
    let finish: (value: unknown) => void = () => undefined;
    action.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    vi.stubGlobal(
      'confirm',
      vi.fn(() => true),
    );
    show({ ...base, link });
    await act(async () => button('stop')?.click());
    expect(button('stopping')?.disabled).toBe(true);
    expect(live()).toBe('stopping');
    await act(async () => finish({ ok: true, menu: base }));
  });

  it('moves the keyboard to the block after the person own change, not after a poll', async () => {
    action.mockResolvedValue({ ok: true, menu: { ...base, available: [only] } });
    vi.stubGlobal(
      'confirm',
      vi.fn(() => true),
    );
    show({ ...base, link, updating: true });
    const block = container.querySelector<HTMLElement>('[data-testid="menu-link"]');
    expect(block?.tabIndex).toBe(-1);
    // The state changed under them (a poll, another tab): the focus stays where it is.
    show({ ...base, available: [only] });
    expect(document.activeElement).not.toBe(block);
    show({ ...base, link, updating: true });
    await act(async () => button('stop')?.click());
    await flush();
    show({ ...base, available: [only], updating: true });
    expect(document.activeElement).toBe(block);
  });

  it('lets a failed or slow update win over the confirmation, and drops it once done', async () => {
    action.mockResolvedValue({ ok: true, menu: base });
    vi.stubGlobal(
      'confirm',
      vi.fn(() => true),
    );
    show({ ...base, link, updating: true });
    await act(async () => button('stop')?.click());
    await flush();
    expect(live()).toBe('done.stopped');
    show({ ...base, link, updating: true, failed: true });
    expect(live()).toBe('state.failed');
    // Nothing due any more: the old confirmation is not repeated.
    show({ ...base, link });
    expect(live()).toBe('');
  });
});

describe('the Carta part without a linked menu', () => {
  it('offers the account menus and links the chosen one', async () => {
    const linked = { ...base, link };
    action.mockResolvedValue({ ok: true, menu: linked });
    const onChanged = vi.fn();
    show(
      {
        ...base,
        available: [only, { id: 'b', slug: 'cafe-sol', businessName: 'Café Sol', language: 'ES' }],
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
    expect(onChanged).toHaveBeenCalledWith(linked);
  });

  it('can link again after unlinking the only menu (the choice follows the new list)', async () => {
    // Linked first: nothing to choose. Then the unlink brings the one menu back.
    show({ ...base, link });
    show({ ...base, available: [only] });
    expect(button('show')?.disabled).toBe(false);
    action.mockResolvedValue({ ok: true, menu: { ...base, link } });
    await act(async () => button('show')?.click());
    await flush();
    expect(action).toHaveBeenCalledWith('es', 'p1', 'a');
  });

  it('follows the list when the chosen menu is gone from it', async () => {
    show({ ...base, available: [only, { ...only, id: 'b', slug: 'otro' }] });
    const select = container.querySelector('select') as HTMLSelectElement;
    await act(async () => {
      select.value = 'b';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    show({ ...base, available: [only] });
    action.mockResolvedValue({ ok: true, menu: { ...base, link } });
    await act(async () => button('show')?.click());
    expect(action).toHaveBeenCalledWith('es', 'p1', 'a');
  });

  it('says what went wrong and does not reload when the link is refused', async () => {
    action.mockResolvedValue({ ok: false, reason: 'taken' });
    const onChanged = vi.fn();
    show({ ...base, available: [only] }, { onChanged });
    await act(async () => button('show')?.click());
    await flush();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('errors.taken');
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('says a definite refusal plainly, without looking at the state', async () => {
    action.mockResolvedValue({ ok: false, reason: 'failed' });
    show({ ...base, available: [only] });
    await act(async () => button('show')?.click());
    await flush();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('errors.failed');
    expect(read).not.toHaveBeenCalled();
  });

  it('takes the change as made when the answer is unsure but the state shows it', async () => {
    action.mockResolvedValue({ ok: false, reason: 'unsure' });
    const latest = { ...base, link, updating: true };
    read.mockResolvedValue(latest);
    const onChanged = vi.fn();
    const onState = vi.fn();
    show({ ...base, available: [{ ...only, id: link.id }] }, { onChanged, onState });
    await act(async () => button('show')?.click());
    await flush();
    expect(read).toHaveBeenCalledWith('es', 'p1');
    // The editor rebuilds its preview through onChanged, as after a successful answer.
    expect(onChanged).toHaveBeenCalledWith(latest);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it('says it failed when the answer is unsure and the state shows nothing changed', async () => {
    action.mockResolvedValue({ ok: false, reason: 'unsure' });
    const unchanged = { ...base, available: [only] };
    read.mockResolvedValue(unchanged);
    const onChanged = vi.fn();
    const onState = vi.fn();
    show({ ...base, available: [only] }, { onChanged, onState });
    await act(async () => button('show')?.click());
    await flush();
    expect(onChanged).not.toHaveBeenCalled();
    // The editor still takes the state it just read.
    expect(onState).toHaveBeenCalledWith(unchanged);
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('errors.failed');
  });

  it('checks the unlink the same way: made when the link is gone, failed when it is still there', async () => {
    action.mockResolvedValue({ ok: false, reason: 'unsure' });
    vi.stubGlobal(
      'confirm',
      vi.fn(() => true),
    );
    const onChanged = vi.fn();
    read.mockResolvedValue({ ...base, link });
    show({ ...base, link }, { onChanged });
    await act(async () => button('stop')?.click());
    await flush();
    expect(onChanged).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('errors.failed');
    const gone = { ...base, available: [only] };
    read.mockResolvedValue(gone);
    await act(async () => button('stop')?.click());
    await flush();
    expect(onChanged).toHaveBeenCalledWith(gone);
  });

  it('does not hold the focus for later when the link id did not change', async () => {
    // The answer leaves the same link in place: the block does not swap, so nothing is waiting
    // for the focus, and a later poll that does swap it must not take it.
    action.mockResolvedValue({ ok: true, menu: { ...base, link, updating: true } });
    vi.stubGlobal(
      'confirm',
      vi.fn(() => true),
    );
    show({ ...base, link });
    await act(async () => button('stop')?.click());
    await flush();
    const block = container.querySelector<HTMLElement>('[data-testid="menu-link"]');
    show({ ...base, available: [only] });
    expect(document.activeElement).not.toBe(block);
  });

  it('says it could not be checked when the state cannot be read either', async () => {
    action.mockRejectedValue(new Error('network'));
    read.mockResolvedValue(null);
    const onState = vi.fn();
    show({ ...base, available: [only] }, { onState });
    await act(async () => button('show')?.click());
    await flush();
    expect(onState).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe('errors.unchecked');
  });

  it('offers to create one in the app when there is none', () => {
    show(base);
    expect(container.querySelector('select')).toBeNull();
    const create = container.querySelector<HTMLAnchorElement>('a[href$="/nueva"]');
    expect(create?.href).toBe('https://menu.example/es/editar/nueva');
    expect(create?.target).toBe('_blank');
  });
});

describe('reading the state again while a build is due', () => {
  it('asks every few seconds while updating, hands the answer on and stops when done', async () => {
    vi.useFakeTimers();
    const done = { ...base, link };
    read.mockResolvedValue(done);
    const onState = vi.fn();
    show({ ...base, link, updating: true }, { onState });
    await act(async () => void vi.advanceTimersByTime(POLL_EVERY_MS));
    expect(read).toHaveBeenCalledWith('es', 'p1');
    expect(onState).toHaveBeenCalledWith(done);
    // The state says it is done: no more asking.
    show({ ...base, link, updating: false }, { onState });
    read.mockClear();
    await act(async () => void vi.advanceTimersByTime(POLL_EVERY_MS * 3));
    expect(read).not.toHaveBeenCalled();
  });

  it('never overlaps two reads: a slow answer is waited for', async () => {
    vi.useFakeTimers();
    let answer: (menu: SiteMenu) => void = () => undefined;
    read.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    show({ ...base, link, updating: true });
    await act(async () => void vi.advanceTimersByTime(POLL_EVERY_MS * 4));
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () => answer({ ...base, link, updating: true }));
    read.mockResolvedValue({ ...base, link, updating: true });
    await act(async () => void vi.advanceTimersByTime(POLL_EVERY_MS));
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('does not ask in a hidden tab', async () => {
    vi.useFakeTimers();
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    show({ ...base, link, updating: true });
    await act(async () => void vi.advanceTimersByTime(POLL_EVERY_MS * 3));
    expect(read).not.toHaveBeenCalled();
  });

  it('stops after a few minutes and says it takes a little longer', async () => {
    vi.useFakeTimers();
    read.mockResolvedValue({ ...base, link, updating: true });
    show({ ...base, link, updating: true });
    await act(async () => void vi.advanceTimersByTime(POLL_FOR_MS + POLL_EVERY_MS * 2));
    expect(live()).toBe('slow');
    read.mockClear();
    await act(async () => void vi.advanceTimersByTime(POLL_EVERY_MS * 5));
    expect(read).not.toHaveBeenCalled();
  });
});

/** What a Server Action that redirects rejects with (a session that ended, for one). */
function redirectError(): unknown {
  try {
    redirect('/es/login');
  } catch (error) {
    return error;
  }
  throw new Error('redirect did not throw');
}

describe('Next redirects of the actions are not swallowed', () => {
  it('lets a redirect of the link action through, without reading the state or saying failed', async () => {
    const error = redirectError();
    action.mockRejectedValue(error);
    show({ ...base, available: [only] });
    // The rejection reaches React (and so Next) instead of being turned into a message.
    await expect(act(async () => button('show')?.click())).rejects.toBe(error);
    expect(read).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it('lets a redirect of the state read through while unsure', async () => {
    action.mockRejectedValue(new Error('network'));
    const error = redirectError();
    read.mockRejectedValue(error);
    show({ ...base, available: [only] });
    await expect(act(async () => button('show')?.click())).rejects.toBe(error);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });
});
