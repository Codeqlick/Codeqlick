import type { ProductSlug } from '@/content/products';
import { AnalyticsPicture } from './AnalyticsPicture';
import { DatabasesPicture } from './DatabasesPicture';
import { FormsPicture } from './FormsPicture';
import { HostingPicture } from './HostingPicture';
import { MonitoringPicture } from './MonitoringPicture';
import { StoragePicture } from './StoragePicture';
import type { PictureProps } from './types';

const PICTURES = {
  hosting: HostingPicture,
  databases: DatabasesPicture,
  storage: StoragePicture,
  forms: FormsPicture,
  analytics: AnalyticsPicture,
  monitoring: MonitoringPicture,
} as const;

/**
 * The picture of a product, drawn from its console tab with example data (architecture 6.2).
 * `compact` is the version the home page and the list of products show.
 */
export function ProductPicture({ slug, ...props }: PictureProps & { slug: ProductSlug }) {
  const Picture = PICTURES[slug];
  return <Picture {...props} />;
}
