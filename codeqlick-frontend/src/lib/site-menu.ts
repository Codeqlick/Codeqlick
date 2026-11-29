import type { SiteMenu } from '@/lib/api/types';

/** What the website's menu is doing, for the label next to its name (architecture 4.20, 2b). */
export type SiteMenuState =
  'extraOff' | 'suspended' | 'paused' | 'empty' | 'failed' | 'updating' | 'shown';

/**
 * The state of the linked menu, most blocking first: the extra is off, the team suspended it,
 * its owner paused it, nothing is left to show, the last build failed, a build is due. It says
 * "updating" only while `updating`. Without a link only `failed` and `updating` are said; otherwise `null`.
 */
export function siteMenuState(
  menu: Pick<SiteMenu, 'enabled' | 'link' | 'updating'> &
    Partial<Pick<SiteMenu, 'failed' | 'visible'>>,
): SiteMenuState | null {
  const { link } = menu;
  // Without a link a build can still be due (the page loses /carta) or have failed.
  if (!link) return menu.failed ? 'failed' : menu.updating ? 'updating' : null;
  if (!menu.enabled) return 'extraOff';
  if (link.suspended) return 'suspended';
  if (!link.enabled) return 'paused';
  if (menu.visible === false) return 'empty';
  if (menu.failed) return 'failed';
  return menu.updating ? 'updating' : 'shown';
}
