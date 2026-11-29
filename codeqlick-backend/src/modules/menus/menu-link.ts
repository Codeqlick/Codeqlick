import type { Menu } from '../../generated/prisma/client.js';
import { hasVisibleItem, readContent } from './menu-content.js';

/** The website that shows a menu (architecture 4.20, part 2b), as the menus module reads it. */
export interface LinkedSite {
  id: string;
  projectId: string;
  slug: string;
  domain: string | null;
  domainState: 'UNREGISTERED' | 'ELSEWHERE' | 'LIVE' | null;
  status: 'NONE' | 'BUILDING' | 'LIVE' | 'FAILED';
  menuEnabled: boolean;
  menuLinkedAt: Date | null;
  menuBuiltAt: Date | null;
  menuDirtyAt: Date | null;
  /** The published content (only its `english` flag is read). */
  content: unknown;
  project: { name: string };
}

/** Whether the app's page is served: enabled and not suspended, with a visible item. */
export function menuShown(menu: Pick<Menu, 'enabled' | 'suspendedAt' | 'content'>): boolean {
  return menu.enabled && menu.suspendedAt === null && hasVisibleItem(readContent(menu.content));
}

/**
 * The link is live (section 4.20): the menu is shown, the site has the extra, its last successful
 * build that included the menu started after the link, and its own domain answers.
 */
export function linkLive(
  menu: Pick<Menu, 'enabled' | 'suspendedAt' | 'content'>,
  site: Pick<LinkedSite, 'menuEnabled' | 'menuLinkedAt' | 'menuBuiltAt' | 'domain' | 'domainState'>,
): boolean {
  return (
    menuShown(menu) &&
    site.menuEnabled &&
    site.menuLinkedAt !== null &&
    site.menuBuiltAt !== null &&
    site.menuBuiltAt >= site.menuLinkedAt &&
    site.domain !== null &&
    site.domainState === 'LIVE'
  );
}

/** The site's address: its domain once LIVE, its preview until then. */
export function siteAddress(
  site: Pick<LinkedSite, 'slug' | 'domain' | 'domainState'>,
  previewDomain: string,
): string {
  return site.domain && site.domainState === 'LIVE'
    ? `https://${site.domain}`
    : `https://${site.slug}.${previewDomain}`;
}

/** The site's published content has its English version. */
export function siteHasEnglish(site: Pick<LinkedSite, 'content'>): boolean {
  return (site.content as { english?: unknown } | null)?.english === true;
}
