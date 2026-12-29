'use client';

import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { Link, usePathname } from '@/i18n/navigation';
import { isActivePath } from './NavLinks';
import styles from './ProductMenu.module.css';

export type ProductMenuItem = {
  href: string;
  name: string;
  line: string;
  /** The product's own path (`/products/hosting`), which marks it as the current one. */
  current?: string;
  /** A complete path with the locale, as a plain `<a>` (a full page load). */
  raw?: boolean;
};

const noSubscribe = () => () => {};
const onClient = () => true;
const onServer = () => false;

/**
 * The header's "Product" entry (architecture 6.2). Without JavaScript, and until the page has
 * hydrated, it is a link to the list of products. Then it is a button that opens the six
 * products: by click or touch, by hover with a mouse, with the keyboard; Escape closes it and
 * gives the focus back to the button, and so does leaving it with the pointer or the focus.
 */
export function ProductMenu({
  label,
  panelLabel,
  href,
  seeAll,
  items,
  current,
  className,
  plain,
}: {
  label: string;
  /** The panel's accessible name. */
  panelLabel: string;
  /** The page of all the products: a path (with the locale when `plain`). */
  href: string;
  seeAll: string;
  items: ProductMenuItem[];
  /** The path of the section (`/products`), which marks the entry as the current one. */
  current: string;
  /** The header's link style, so the entry looks like its neighbours. */
  className: string;
  plain?: boolean;
}) {
  const pathname = usePathname();
  const ready = useSyncExternalStore(noSubscribe, onClient, onServer);
  const panelId = useId();
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  // With a mouse the pointer already opened the menu: a click keeps it open instead of closing it.
  const pointer = useRef('');
  // Open "for a given path": navigating anywhere closes it without an effect.
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === pathname;
  const setOpen = (value: boolean) => setOpenOn(value ? pathname : null);
  const isCurrent = isActivePath(pathname, current);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // Focus back on the button only when it was inside the menu.
      const inside = root.current?.contains(document.activeElement);
      setOpenOn(null);
      if (inside) button.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  if (!ready) {
    return (
      <div className={styles.root}>
        <a href={href} className={className} aria-current={isCurrent ? 'page' : undefined}>
          {label}
        </a>
      </div>
    );
  }

  const link = (
    item: { href: string; raw?: boolean; current?: string },
    children: React.ReactNode,
    cls: string,
  ) => {
    const aria = item.current && isActivePath(pathname, item.current) ? 'page' : undefined;
    return item.raw ? (
      <a href={item.href} className={cls} onClick={() => setOpen(false)} aria-current={aria}>
        {children}
      </a>
    ) : (
      <Link href={item.href} className={cls} onClick={() => setOpen(false)} aria-current={aria}>
        {children}
      </Link>
    );
  };

  return (
    <div
      ref={root}
      className={styles.root}
      onPointerEnter={(event) => {
        if (event.pointerType === 'mouse') setOpen(true);
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === 'mouse') setOpen(false);
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <button
        ref={button}
        type="button"
        className={`${className} ${styles.trigger}`}
        aria-expanded={open}
        aria-controls={panelId}
        aria-current={isCurrent ? 'page' : undefined}
        onPointerDown={(event) => {
          pointer.current = event.pointerType;
        }}
        onClick={() => setOpen(pointer.current === 'mouse' ? true : !open)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') {
            event.preventDefault();
            setOpen(true);
            // The first link, once the panel is shown.
            requestAnimationFrame(() => root.current?.querySelector<HTMLElement>('ul a')?.focus());
          }
        }}
      >
        {label}
        <svg className={styles.chevron} viewBox="0 0 12 12" aria-hidden="true">
          <path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
        </svg>
      </button>
      <div id={panelId} className={styles.panel} hidden={!open}>
        <ul className={styles.list} aria-label={panelLabel}>
          {items.map((item) => (
            <li key={item.href}>
              {link(
                item,
                <>
                  <span className={styles.name}>{item.name}</span>
                  <span className={styles.line}>{item.line}</span>
                </>,
                styles.item,
              )}
            </li>
          ))}
        </ul>
        {link({ href, raw: plain }, seeAll, styles.all)}
      </div>
    </div>
  );
}
