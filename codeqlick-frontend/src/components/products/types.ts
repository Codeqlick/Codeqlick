import type { AppLocale } from '@/i18n/routing';
import type { CloudPlanOffer } from '@/lib/api/cloud';

/** What every product picture takes (architecture 6.2). */
export type PictureProps = {
  locale: AppLocale;
  /** A smaller version for the home page and the list of products: fewer rows, no tabs. */
  compact?: boolean;
  /** The domain projects are published under, for the example addresses. */
  domain: string;
  /** The free plan's limits from the public offer; without them the pictures show no maximum. */
  free?: CloudPlanOffer['limits']['FREE'] | null;
};

/** The tabs of a project, in the console's order, for the picture of the one that is active. */
export const PROJECT_TABS = [
  'deployments',
  'comments',
  'builds',
  'git',
  'notifications',
  'analytics',
  'kv',
  'databases',
  'storage',
  'domains',
  'forms',
  'settings',
] as const;
export type ProjectTab = (typeof PROJECT_TABS)[number];
