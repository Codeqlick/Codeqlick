import { describe, expect, it } from 'vitest';
import { getOutline } from '@/lib/markdown-outline';
import { MENU_TERMS_ANCHOR } from './anchors';
import { legalDocument } from './index';

const OWNER = { name: 'Owner Name' };

const TEXTS = {
  es: {
    heading: '## Menu (cartas y catálogos)',
    intro: 'aunque no compre nada',
    section: [
      'precios',
      'alérgenos',
      'no verifica',
      'suspender',
      'confirmar la información con el establecimiento',
      'permiso para publicarla',
      'padre, madre o tutor',
    ],
  },
  en: {
    heading: '## Menu (menus and catalogues)',
    intro: 'even if they buy nothing',
    section: [
      'prices',
      'allergen',
      "doesn't verify",
      'suspend',
      'confirm the information with the establishment',
      'permission to publish it',
      'parent or guardian',
    ],
  },
} as const;

describe('the Menu section of the terms (architecture 4.20)', () => {
  it.each(['en', 'es'] as const)('covers allergens and suspension (%s)', (locale) => {
    const { heading, intro, section } = TEXTS[locale];
    const [before = '', after = ''] = legalDocument('terms', OWNER, locale).markdown.split(heading);
    expect(before).toContain(intro);
    const text = after.split('\n## ')[0];
    for (const part of section) expect(text).toContain(part);
  });

  it.each(['en', 'es'] as const)('the terms have the section the checkbox links (%s)', (locale) => {
    const { markdown } = legalDocument('terms', OWNER, locale);
    expect(getOutline(markdown).map((entry) => entry.id)).toContain(MENU_TERMS_ANCHOR[locale]);
  });
});

describe('Menu in the privacy policy (architecture 4.20)', () => {
  it.each([
    ['es', '## Menu: cartas y catálogos', ['fotos', 'metadatos', 'público', '35 días', '16 días']],
    ['en', '## Menu: menus and catalogues', ['photos', 'metadata', 'public', '35 days', '16 days']],
  ] as const)('says what is kept, who sees it and for how long (%s)', (locale, heading, parts) => {
    const [, after = ''] = legalDocument('privacy', OWNER, locale).markdown.split(heading);
    const text = after.split('\n## ')[0];
    for (const part of parts) expect(text).toContain(part);
  });
});
