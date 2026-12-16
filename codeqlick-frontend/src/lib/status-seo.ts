import 'server-only';
import type { Metadata } from 'next';
import { SITE_LOCALES, routing } from '@/i18n/routing';
import { env } from '@/lib/env';
import { statusHostFor } from '@/lib/status-host';

/** The status host's origin next to SITE_URL: https://codeqlick.com → https://status.codeqlick.com */
export function statusOrigin(): string {
  const site = new URL(env.SITE_URL);
  return `${site.protocol}//${statusHostFor(site.host)}`;
}

/** Absolute address of the status page in a language (`/{locale}` on its host). */
export function statusUrl(locale: string): string {
  return `${statusOrigin()}/${locale}`;
}

/** Canonical + hreflang (x-default: the default locale) of the status page, on its own host. */
export function statusAlternates(locale: string): NonNullable<Metadata['alternates']> {
  const languages: Record<string, string> = {};
  for (const l of SITE_LOCALES) languages[l] = statusUrl(l);
  languages['x-default'] = statusUrl(routing.defaultLocale);
  return { canonical: statusUrl(locale), languages };
}
