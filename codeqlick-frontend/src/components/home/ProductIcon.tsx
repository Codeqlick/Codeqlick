import type { ProductSlug } from '@/content/products';

/** Small line icons for the products, on phones, where the pictures would be six screens tall. */
const PATHS: Record<ProductSlug, string> = {
  hosting: 'M12 3l9 5-9 5-9-5 9-5zM3 13l9 5 9-5M3 17l9 5 9-5',
  databases:
    'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3',
  forms: 'M3 5h18v14H3zM3 7l9 7 9-7',
  storage: 'M4 8h16l-1.5 12h-13zM3 4h18v4H3z',
  analytics: 'M4 20V4M4 20h16M8 16v-5M12 16V8M16 16v-3',
  monitoring: 'M3 12h4l3-8 4 16 3-8h4',
};

export function ProductIcon({ slug, className }: { slug: ProductSlug; className?: string }) {
  return (
    <svg
      className={className}
      width="28"
      height="28"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={PATHS[slug]} />
    </svg>
  );
}
