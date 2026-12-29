'use client';

import { Link, usePathname } from '@/i18n/navigation';

/** True when `pathname` is `href` or one of its subpages (e.g. a post under /blog). */
export function isActivePath(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** The header's text links, marking the section the visitor is in with aria-current. */
export function NavLinks({
  items,
  className,
}: {
  /**
   * `raw`: a complete address (a section of the home page, another host), as a plain link;
   * `current`: the page it is the section of (`/pricing`), so a plain link is marked too.
   */
  items: { href: string; label: string; raw?: boolean; current?: string }[];
  className?: string;
}) {
  const pathname = usePathname();
  return items.map((item) =>
    item.raw ? (
      <a
        key={item.href}
        href={item.href}
        className={className}
        aria-current={item.current && isActivePath(pathname, item.current) ? 'page' : undefined}
      >
        {item.label}
      </a>
    ) : (
      <Link
        key={item.href}
        href={item.href}
        className={className}
        aria-current={isActivePath(pathname, item.href) ? 'page' : undefined}
      >
        {item.label}
      </Link>
    ),
  );
}
