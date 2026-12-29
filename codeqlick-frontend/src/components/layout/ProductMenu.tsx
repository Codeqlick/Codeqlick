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
  // A press is going on inside the menu: WebKit sends a blur to nowhere before the click.
  const pressing = useRef(false);
  // Open "for a given path": navigating anywhere closes it without an effect.
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === pathname;
  const setOpen = (value: boolean) => setOpenOn(value ? pathname : null);
  const isCurrent = isActivePath(pathname, current);

  useEffect(() => {
    const release = () => setTimeout(() => (pressing.current = false), 0);
    document.addEventListener('pointerup', release);
    document.addEventListener('pointercancel', release);
    // WebKit ends the drag of a link with neither of the two.
    document.addEventListener('dragend', release);
    return () => {
      document.removeEventListener('pointerup', release);
      document.removeEventListener('pointercancel', release);
      document.removeEventListener('dragend', release);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    // A tap or click outside closes it: WebKit gives no focus to a tapped button, so the blur
    // alone can't be relied on.
    const onOutside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node | null)) setOpenOn(null);
    };
    document.addEventListener('pointerdown', onOutside);
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // Focus back on the button only when it was inside the menu.
      const inside = root.current?.contains(document.activeElement);
      setOpenOn(null);
      if (inside) button.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onOutside);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  /** A link of the menu; `section` marks it for the whole section, else only for its own path. */
  const link = (
    item: { href: string; raw?: boolean; current?: string },
    children: React.ReactNode,
    cls: string,
    section = false,
  ) => {
    const here = item.current
      ? section
        ? isActivePath(pathname, item.current)
        : pathname === item.current
      : false;
    const aria = here ? 'page' : undefined;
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

  if (!ready) {
    return (
      <div className={styles.root}>
        {link({ href, raw: plain, current }, label, className, true)}
      </div>
    );
  }

  return (
    <div
      ref={root}
      className={styles.root}
      onPointerEnter={(event) => {
        if (event.pointerType === 'mouse') setOpen(true);
      }}
      onPointerDown={() => {
        pressing.current = true;
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === 'mouse') setOpen(false);
      }}
      onBlur={(event) => {
        // No `relatedTarget` is either a press inside the menu on something that takes no focus
        // (WebKit: the click that follows must not be lost) or the focus leaving the page.
        if (!event.relatedTarget) {
          if (!pressing.current) setOpen(false);
          return;
        }
        if (!event.currentTarget.contains(event.relatedTarget as Node)) setOpen(false);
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
        onClick={(event) => {
          // A mouse click keeps it open; a click made by Enter or Space (`detail` 0) toggles it.
          const byMouse = pointer.current === 'mouse' && event.detail > 0;
          pointer.current = '';
          setOpen(byMouse ? true : !open);
        }}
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
        {link({ href, raw: plain, current }, seeAll, styles.all)}
      </div>
    </div>
  );
}
