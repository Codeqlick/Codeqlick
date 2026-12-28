/**
 * The answer of the old host, cloud.codeqlick.com (architecture 6.3.1, owner's decision of
 * 2026-12-29): it serves nothing and redirects nothing. Every request, whatever its method and
 * path, gets `410 Gone` and a page of ours that says the console is at codeqlick.com, with a plain
 * link to the home page. Pure (the proxy sets the cookies): the texts are here in both languages
 * because this page is not rendered by the app, so it cannot use next-intl's messages.
 */
import { routing, type AppLocale } from '@/i18n/routing';
import { localeOf } from './locales';

const TEXTS: Record<AppLocale, { title: string; lead: string; link: string; lang: string }> = {
  en: {
    title: 'The console is now at codeqlick.com',
    lead: 'Codeqlick lives at codeqlick.com, and this address no longer serves anything. Sign in there to find your teams, projects and the documentation.',
    link: 'Go to codeqlick.com',
    lang: 'en',
  },
  es: {
    title: 'La consola ya está en codeqlick.com',
    lead: 'Codeqlick está en codeqlick.com y esta dirección ya no sirve nada. Inicia sesión allí para encontrar tus equipos, tus proyectos y la documentación.',
    link: 'Ir a codeqlick.com',
    lang: 'es',
  },
};

/** The page's own style (brand tokens: ink, blush, fuchsia dark, the body font's fallbacks). */
export const OLD_HOST_STYLE =
  'body{margin:0;min-height:100vh;display:grid;place-items:center;padding:1.5rem;background:#FCEAF3;color:#14101F;font:1rem/1.6 "IBM Plex Sans",system-ui,sans-serif}main{max-width:32rem}h1{margin:0 0 .75rem;font:700 1.75rem/1.2 "Space Grotesk",system-ui,sans-serif}a{color:#A80F5E;font-weight:600}a:focus-visible{outline:3px solid #14101F;outline-offset:3px}';

/** The `sha256-…` source of `OLD_HOST_STYLE` for the policy (a test checks it). */
export const OLD_HOST_STYLE_HASH = 'sha256-2P7qsNLcYaFEEQZk8TQoxAPk5HjI727f4rAyUkS7CO0=';

/**
 * The page's language: the path's (`/es/…`), else the first language of `Accept-Language` the
 * site has, else English.
 */
export function oldHostLocale(pathname: string, acceptLanguage: string | null): AppLocale {
  const fromPath = localeOf(pathname)?.locale;
  if (fromPath) return fromPath;
  for (const part of (acceptLanguage ?? '').split(',')) {
    const tag = part.split(';')[0]?.trim().toLowerCase().split('-')[0];
    const found = routing.locales.find((locale) => locale === tag);
    if (found) return found;
  }
  return 'en';
}

/** Where the link goes: the home page of the main host, in the page's language. */
export function oldHostTarget(host: string, protocol: string, locale: AppLocale): string {
  const main = host.replace(/^cloud\./i, '').replace(/^www\./i, '');
  return `${protocol}//${main}/${locale}`;
}

export function oldHostPage(locale: AppLocale, homeUrl: string): string {
  const text = TEXTS[locale];
  const escaped = homeUrl.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  return `<!doctype html>
<html lang="${text.lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${text.title} · Codeqlick</title>
<style>${OLD_HOST_STYLE}</style>
</head>
<body>
<main>
<h1>${text.title}</h1>
<p>${text.lead}</p>
<p><a href="${escaped}">${text.link}</a></p>
</main>
</body>
</html>
`;
}

/** The headers of the answer: no cache, no indexing, a policy that allows no script at all. */
export function oldHostHeaders(): Record<string, string> {
  return {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Robots-Tag': 'noindex',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': `default-src 'none'; style-src '${OLD_HOST_STYLE_HASH}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  };
}
