/**
 * Public site constants. Safe for both server and client bundles (no secrets).
 */
export const SITE_NAME = 'Codeqlick';
export const CONTACT_EMAIL = 'hello@codeqlick.com';
export const TAGLINE = 'Redefining information technology in society';

export const SOCIAL_LINKS = [
  { name: 'Facebook', href: 'https://facebook.com/Codeqlick' },
  { name: 'Instagram', href: 'https://instagram.com/Codeqlick' },
  { name: 'X', href: 'https://x.com/Codeqlick' },
] as const;

export const STACK = [
  'TypeScript',
  'React',
  'Next.js',
  'Node.js',
  'NestJS',
  'PostgreSQL',
  'Docker',
  'Stripe',
] as const;

/**
 * Creating an account and landing in the platform's console, on this same host (architecture
 * 6.3.1): the sign-up carries on to the console as the site's own client, and the confirmation
 * email leads there too (not to the client portal). A plain link: the console has its own policy.
 */
export const signUpHref = (locale: string) => `/${locale}/register?next=/${locale}/console`;
/** The console: it asks a signed-out visitor to sign in. */
export const consoleHref = (locale: string) => `/${locale}/console`;
/** The documentation; `/docs` redirects to its own site once it has one. */
export const docsHref = (locale: string) => `/${locale}/docs`;
/** The plans and prices. */
export const pricingHref = (locale: string) => `/${locale}/pricing`;
/** The terms of use of the platform, from an anchor if given. */
export const termsHref = (locale: string, anchor?: string) =>
  `/${locale}/terms-of-use${anchor ? `#${anchor}` : ''}`;
