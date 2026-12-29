import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import { SubdomainsChange, SurfaceCtSection } from './SurfaceCt';

type Locale = 'en' | 'es';

const html = (node: ReactNode, locale: Locale = 'en') =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : es} timeZone="UTC">
      {node}
    </NextIntlClientProvider>,
  );

const section = (
  snapshotCt: Parameters<typeof SurfaceCtSection>[0]['snapshotCt'],
  added: string[] = [],
  locale: Locale = 'en',
) => html(<SurfaceCtSection domain="example.com" snapshotCt={snapshotCt} added={added} />, locale);

const many = (count: number) =>
  Array.from({ length: count }, (_, i) => `h${String(i).padStart(2, '0')}.example.com`);

describe('SurfaceCtSection', () => {
  it('lists the names, marks the new ones with text and states the scope', () => {
    const out = section({ names: ['a.example.com', 'b.example.com'] }, ['b.example.com']);
    expect(out).toContain('<h2');
    expect(out).toContain('Subdomains in certificate logs');
    expect(out).toContain('2 names found in this scan');
    expect(out).toContain('Only names under example.com are watched');
    expect(out).toContain('verify the root domain to watch all its subdomains');
    expect(out).toContain('public Certificate Transparency logs');
    expect(out).toContain('no request is made to them');
    expect(out.match(/<li/g)).toHaveLength(2);
    expect(out.match(/>New</g)).toHaveLength(1);
    expect(out).toMatch(/b\.example\.com<\/span><span[^>]*>New</);
    expect(out).not.toContain('<details');
    expect(out).not.toContain('<a ');
  });

  it('folds the names after the first 20 into a details element', () => {
    const out = section({ names: many(25) });
    expect(out.match(/<li/g)).toHaveLength(25);
    expect(out).toContain('<details');
    expect(out).toContain('<summary>Show the other 5</summary>');
    expect(out.indexOf('h19.example.com')).toBeLessThan(out.indexOf('<details'));
    expect(out.indexOf('h20.example.com')).toBeGreaterThan(out.indexOf('<details'));
  });

  it('says so when no names were found', () => {
    expect(section({ names: [] })).toContain('No names found in this scan.');
  });

  it('says the logs could not be read', () => {
    const out = section({ names: null, error: 'unavailable' });
    expect(out).toContain('Couldn&#x27;t read the certificate logs on this scan');
    expect(out).not.toContain('<li');
  });

  it('says there are too many names', () => {
    const out = section({ names: null, error: 'too_many' });
    expect(out).toContain('Too many names to watch (over 2,000)');
    expect(out).not.toContain('<li');
  });

  it('says it was not read for a scan from before', () => {
    const out = section(undefined);
    expect(out).toContain('Not read on this scan');
    expect(out).toContain('Only names under example.com are watched');
  });

  it('is written in Spanish too', () => {
    const named = section({ names: ['a.example.com', 'b.example.com'] }, ['a.example.com'], 'es');
    expect(named).toContain('Subdominios en los registros de certificados');
    expect(named).toContain('2 nombres encontrados en este análisis');
    expect(named).toContain('Solo se vigilan los nombres bajo example.com');
    expect(named).toContain('>Nuevo<');
    expect(section({ names: null, error: 'too_many' }, [], 'es')).toContain(
      'Demasiados nombres para vigilar (más de 2.000)',
    );
    expect(section({ names: null, error: 'unavailable' }, [], 'es')).toContain(
      'No se han podido leer los registros de certificados en este análisis',
    );
    expect(section(undefined, [], 'es')).toContain('No se leyó en este análisis');
    expect(section({ names: many(21) }, [], 'es')).toContain(
      '<summary>Mostrar los otros 1</summary>',
    );
  });
});

describe('SubdomainsChange', () => {
  it('writes the new names and how many were left out', () => {
    const out = html(<SubdomainsChange added={['a.example.com', 'b.example.com']} more={3} />);
    expect(out).toContain('New subdomains in certificate logs:');
    expect(out).toContain('a.example.com · b.example.com');
    expect(out).toContain('+3 more');
  });

  it('leaves out the count when nothing was cut, and speaks Spanish', () => {
    const out = html(<SubdomainsChange added={['a.example.com']} more={0} />, 'es');
    expect(out).toContain('Nuevos subdominios en los registros de certificados:');
    expect(out).not.toContain('más');
    expect(html(<SubdomainsChange added={['a.example.com']} more={2} />, 'es')).toContain('+2 más');
  });
});
