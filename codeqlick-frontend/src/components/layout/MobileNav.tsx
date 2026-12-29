'use client';

import { useEffect, useState } from 'react';
import { Link, usePathname } from '@/i18n/navigation';
import { buttonClassName } from '@/components/ui/buttonStyles';
import { LocaleSwitcher } from './LocaleSwitcher';
import { isActivePath } from './NavLinks';
import styles from './MobileNav.module.css';

type Item = {
  href: string;
  label: string;
  /** A complete address (a section of the home page, another host), as a plain link. */
  raw?: boolean;
  /** The page it is the section of (`/pricing`), so a plain link is marked as the current one. */
  current?: string;
  /** Marked as the current page only on exactly that path, not on the pages under it. */
  exact?: boolean;
  /** Smaller links under the item (the products under "Product"). */
  children?: Item[];
};

/**
 * Menu button + panel shown below 1060px. The text nav links are hidden at that width; below
 * 480px the header's call to action is too, and lives at the end of this panel.
 */
export function MobileNav({
  items,
  labels,
  cta,
}: {
  items: Item[];
  labels: { open: string; close: string; menu: string };
  /** Main call to action (a complete address), shown as a full-width button at the end of the panel. */
  cta?: { href: string; label: string };
}) {
  const pathname = usePathname();
  // The panel is "open for a given path": navigating elsewhere closes it without an effect.
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === pathname;
  const setOpen = (value: boolean) => setOpenOn(value ? pathname : null);

  // Close on Escape.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpenOn(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  return (
    <div className={styles.root}>
      <button
        type="button"
        className={styles.toggle}
        aria-expanded={open}
        aria-controls="mobile-nav-panel"
        aria-label={open ? labels.close : labels.open}
        onClick={() => setOpen(!open)}
      >
        <svg
          className={styles.icon}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          aria-hidden="true"
        >
          {open ? <path d="M6 6l12 12M18 6L6 18" /> : <path d="M4 7h16M4 12h16M4 17h16" />}
        </svg>
      </button>
      <div id="mobile-nav-panel" className={styles.panel} hidden={!open}>
        <ul className={styles.list} aria-label={labels.menu}>
          {items.map((item) => (
            <li key={item.href}>
              <MobileLink
                item={item}
                pathname={pathname}
                className={styles.item}
                onNavigate={() => setOpen(false)}
              />
              {item.children ? (
                <ul className={styles.sublist}>
                  {item.children.map((child) => (
                    <li key={child.href}>
                      <MobileLink
                        item={child}
                        pathname={pathname}
                        className={styles.subitem}
                        onNavigate={() => setOpen(false)}
                      />
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          ))}
        </ul>
        <div className={styles.footer}>
          <LocaleSwitcher />
          {cta ? (
            <a
              href={cta.href}
              className={buttonClassName({ size: 'sm' })}
              data-umami-event="cta-header-signup"
            >
              {cta.label}
            </a>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function MobileLink({
  item,
  pathname,
  className,
  onNavigate,
}: {
  item: Item;
  pathname: string;
  className: string;
  onNavigate: () => void;
}) {
  const target = item.current ?? item.href;
  const current = (item.exact ? pathname === target : isActivePath(pathname, target))
    ? 'page'
    : undefined;
  return item.raw ? (
    <a
      href={item.href}
      className={className}
      onClick={onNavigate}
      aria-current={item.current ? current : undefined}
    >
      {item.label}
    </a>
  ) : (
    <Link href={item.href} className={className} aria-current={current}>
      {item.label}
    </Link>
  );
}
