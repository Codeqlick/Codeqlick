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
