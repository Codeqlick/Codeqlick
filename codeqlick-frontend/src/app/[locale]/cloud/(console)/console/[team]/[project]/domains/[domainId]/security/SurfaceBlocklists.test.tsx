import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import { describeSurfaceChange } from '@/lib/surface';
import {
  DefacementChange,
  ScriptsChange,
  SurfaceBlocklistsSection,
  SurfaceHomepageSection,
} from './SurfaceBlocklists';

type Locale = 'en' | 'es';

const html = (node: ReactNode, locale: Locale = 'en') =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : es} timeZone="UTC">
      {node}
    </NextIntlClientProvider>,
  );

describe('SurfaceBlocklistsSection', () => {
  it('shows each resolver with a text state and no outside links', () => {
    const out = html(
      <SurfaceBlocklistsSection blocklists={{ cloudflare: 'listed', quad9: 'clear' }} />,
    );
    expect(out).toContain('<h2');
    expect(out).toContain('Blocklists');
    expect(out).toContain('Cloudflare (1.1.1.2)');
    expect(out).toContain('Quad9 (9.9.9.9)');
    expect(out).toContain('>Blocked<');
    expect(out).toContain('>Not blocked<');
    expect(out).toContain('people using it can&#x27;t reach the site');
    expect(out.match(/<li/g)).toHaveLength(2);
    expect(out).not.toContain('<a ');
  });

  it('says a resolver could not be checked', () => {
    const out = html(
      <SurfaceBlocklistsSection blocklists={{ cloudflare: null, quad9: 'clear' }} />,
    );
    expect(out).toContain('Couldn&#x27;t check');
  });

  it('says it was not checked for a scan from before', () => {
    const out = html(<SurfaceBlocklistsSection blocklists={undefined} />);
    expect(out).toContain('Not checked on this scan');
    expect(out).not.toContain('<li');
  });

  it('is written in Spanish too', () => {
    const out = html(
      <SurfaceBlocklistsSection blocklists={{ cloudflare: 'listed', quad9: null }} />,
      'es',
    );
    expect(out).toContain('Listas de bloqueo');
    expect(out).toContain('>Bloqueado<');
    expect(out).toContain('No se pudo comprobar');
    expect(html(<SurfaceBlocklistsSection blocklists={undefined} />, 'es')).toContain(
      'No se comprobó en este análisis',
    );
  });
});

describe('SurfaceHomepageSection', () => {
  const page = {
    status: 200,
    title: 'My site',
    signatures: ['hacked-by', 'cyber-army'],
    scripts: ['cdn.example.net', 'old.example.org'],
  };

  it('shows the title, marks new scripts and writes the phrases', () => {
    const out = html(<SurfaceHomepageSection page={page} added={['cdn.example.net']} />);
    expect(out).toContain('Homepage');
    expect(out).toContain('My site');
    expect(out).toContain('the homepage the scan already downloads');
    expect(out.match(/>New</g)).toHaveLength(1);
    expect(out).toMatch(/cdn\.example\.net<\/span><span[^>]*>New</);
    expect(out).toContain('>hacked by<');
    expect(out).toContain('>cyber army<');
    expect(out).not.toContain('hacked-by');
  });

  it('says none when the page is clean', () => {
    const out = html(
      <SurfaceHomepageSection
        page={{ ...page, title: null, signatures: [], scripts: [] }}
        added={[]}
      />,
    );
    expect(out).toContain('No title');
    expect(out).not.toContain('<li');
    expect(out.match(/>None</g)).toHaveLength(2);
  });

  it('says it was not read when the page is null or absent', () => {
    expect(html(<SurfaceHomepageSection page={null} added={[]} />)).toContain(
      'Not read on this scan',
    );
    expect(html(<SurfaceHomepageSection page={undefined} added={[]} />)).toContain(
      'Not read on this scan',
    );
  });

  it('is written in Spanish too', () => {
    const out = html(<SurfaceHomepageSection page={page} added={['cdn.example.net']} />, 'es');
    expect(out).toContain('Página de inicio');
    expect(out).toContain('Scripts de otros dominios');
    expect(out).toContain('Señales de defacement');
    expect(out).toContain('>Nuevo<');
    expect(html(<SurfaceHomepageSection page={null} added={[]} />, 'es')).toContain(
      'No se leyó en este análisis',
    );
  });
});

describe('change lines', () => {
  it('writes the scripts with the hint, and what was left out', () => {
    const out = html(<ScriptsChange added={['a.example.net', 'b.example.net']} more={4} />);
    expect(out).toContain('Scripts from new domains on the homepage:');
    expect(out).toContain('a.example.net · b.example.net');
    expect(out).toContain('+4 more');
    expect(out).toContain('an injected script can steal what visitors type');
    expect(html(<ScriptsChange added={['a.example.net']} more={0} />, 'es')).toContain(
      'Scripts de dominios nuevos en la página de inicio:',
    );
  });

  it('quotes the defacement phrases per language', () => {
    expect(html(<DefacementChange phrases={['hacked by', 'greetz']} />)).toContain(
      'Signs of defacement on the homepage: &quot;hacked by&quot;, &quot;greetz&quot;',
    );
    expect(html(<DefacementChange phrases={['hacked by']} />, 'es')).toContain(
      'Señales de defacement en la página de inicio: «hacked by»',
    );
  });

  it('describes the new kinds', () => {
    const none = () => null;
    expect(describeSurfaceChange({ kind: 'blocklisted', resolver: 'quad9' }, none)).toMatchObject({
      key: 'blocklisted',
      values: { resolver: 'quad9' },
    });
    expect(
      describeSurfaceChange(
        {
          kind: 'defacement',
          signatures: ['hacked-by', 'h4cked', 'defaced-by', 'greetz', 'cyber-army'],
        },
        none,
      ).added,
    ).toEqual(['hacked by', 'h4cked', 'defaced by', 'greetz', 'cyber army']);
    expect(describeSurfaceChange({ kind: 'title', from: 'A', to: 'B' }, none).values).toEqual({
      from: 'A',
      to: 'B',
    });
    expect(
      describeSurfaceChange({ kind: 'scripts', added: ['x.net'], more: 2 }, none),
    ).toMatchObject({
      key: 'scripts',
      added: ['x.net'],
      more: 2,
    });
  });

  it('has the blocklisted and title lines in both languages', () => {
    const t = (l: Locale) => (l === 'en' ? en : es).Cloud.surface.changes;
    expect(t('en').blocklisted).toContain("Cloudflare's malware-filtering DNS (1.1.1.2)");
    expect(t('es').blocklisted).toContain('DNS con filtro de malware de Cloudflare (1.1.1.2)');
    expect(t('en').blocklisted).toContain('Quad9 (9.9.9.9)');
    expect(t('es').title).toContain('«{from}» → «{to}»');
    expect(t('en').title).toContain('"{from}" → "{to}"');
  });
});
