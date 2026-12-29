// @vitest-environment happy-dom
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ pathname: '/' }));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children, ...props }: ComponentProps<'a'> & { href: string }) => (
    <a href={`/es${href}`} data-client-link="" {...props}>
      {children}
    </a>
  ),
  usePathname: () => nav.pathname,
}));

const { ProductMenu } = await import('./ProductMenu');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const items = [
  {
    href: '/products/hosting',
    name: 'Hosting',
    line: 'Static sites',
    current: '/products/hosting',
  },
  { href: '/products/forms', name: 'Forms', line: 'Forms', current: '/products/forms' },
];
const plainItems = items.map((item) => ({ ...item, href: `/es${item.href}`, raw: true }));

const menu = (plain = false) => (
  <ProductMenu
    label="Product"
    panelLabel="Products"
    href={plain ? '/es/products' : '/products'}
    seeAll="See all products"
    items={plain ? plainItems : items}
    current="/products"
    className="link"
    plain={plain}
  />
);

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  nav.pathname = '/';
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const show = (plain = false) => act(() => root.render(menu(plain)));
const button = () => host.querySelector<HTMLButtonElement>('button')!;
const panel = () => host.querySelector<HTMLElement>('div[id]')!;

describe('the header’s Product menu (architecture 6.2)', () => {
  it('is a link to the list of products until the page runs: without JavaScript it still works', () => {
    const html = renderToString(menu());
    expect(html).toContain('<a href="/products" class="link">Product</a>');
    expect(html).not.toContain('<button');
    expect(html).not.toContain('Hosting');
  });

  it('is a button that says whether it is open, controlling a panel of links', () => {
    show();
    expect(button().getAttribute('aria-expanded')).toBe('false');
    expect(button().getAttribute('aria-controls')).toBe(panel().id);
    expect(panel().hidden).toBe(true);
    act(() => button().click());
    expect(button().getAttribute('aria-expanded')).toBe('true');
    expect(panel().hidden).toBe(false);
    const links = [...panel().querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(links).toEqual(['/es/products/hosting', '/es/products/forms', '/es/products']);
    expect(panel().querySelector('ul')?.getAttribute('aria-label')).toBe('Products');
  });

  it('closes with Escape and gives the focus back to the button', () => {
    show();
    act(() => button().click());
    act(() => panel().querySelector('a')!.focus());
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(button().getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(button());
  });

  it('opens with the pointer of a mouse and closes when it leaves; a touch needs a tap', () => {
    show();
    const root_ = host.firstElementChild!;
    // React listens to pointerover/out for enter/leave.
    act(() => {
      root_.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }));
    });
    expect(button().getAttribute('aria-expanded')).toBe('true');
    act(() => {
      root_.dispatchEvent(
        new PointerEvent('pointerout', {
          bubbles: true,
          pointerType: 'mouse',
          relatedTarget: document.body,
        }),
      );
    });
    expect(button().getAttribute('aria-expanded')).toBe('false');
    act(() => {
      root_.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'touch' }));
    });
    expect(button().getAttribute('aria-expanded')).toBe('false');
  });

  it('closes when the focus leaves it', () => {
    show();
    act(() => button().click());
    act(() => {
      host.firstElementChild!.dispatchEvent(
        new FocusEvent('focusout', { bubbles: true, relatedTarget: document.body }),
      );
    });
    expect(button().getAttribute('aria-expanded')).toBe('false');
  });

  it('marks the entry and the product as the current page on the product pages', () => {
    nav.pathname = '/products/forms';
    show();
    expect(button().getAttribute('aria-current')).toBe('page');
    act(() => button().click());
    const current = [...panel().querySelectorAll('a[aria-current="page"]')].map(
      (a) => a.textContent,
    );
    expect(current).toEqual(['FormsForms']);
  });

  it('in the frame of the documentation, terms and report it is made of plain links', () => {
    show(true);
    act(() => button().click());
    expect(panel().querySelectorAll('[data-client-link]')).toHaveLength(0);
    expect([...panel().querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual([
      '/es/products/hosting',
      '/es/products/forms',
      '/es/products',
    ]);
    expect(renderToString(menu(true))).toContain('<a href="/es/products" class="link">Product</a>');
  });
});
