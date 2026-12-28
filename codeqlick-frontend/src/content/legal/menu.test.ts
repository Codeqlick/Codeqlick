import { describe, expect, it } from 'vitest';
import { getOutline } from '@/lib/markdown-outline';
import { MENU_PLAN_TERMS_ANCHOR, MENU_TERMS_ANCHOR } from './anchors';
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

describe('Menu’s paid plan in the legal texts (architecture 4.20, 3e)', () => {
  const PLAN = {
    es: {
      heading: '## Plan de pago de Menu',
      named: 'la sección «Plan de pago de Menu»',
      parts: [
        '5 € al mes más IVA',
        '5 cartas',
        '60 fotos',
        'Hecho con Codeqlick',
        'sin permanencia',
        'Gestionar el plan',
        'no se devuelve',
        'nada se quita de internet',
        'sin reembolso',
        '14 días',
        'un mes de antelación',
      ],
      updated: '22 de diciembre de 2026',
      privacyUpdated: '29 de diciembre de 2026',
      privacy: ['el plan de pago de Menu, el pago', 'o el plan de pago de Menu:'],
    },
    en: {
      heading: '## Menu paid plan',
      named: 'the section "Menu paid plan"',
      parts: [
        '5 € a month plus VAT',
        '5 menus',
        '60 photos',
        'Made with Codeqlick',
        'no minimum term',
        'Manage the plan',
        "isn't refunded",
        'nothing is taken offline',
        'without a refund',
        '14 days',
        'one month before',
      ],
      updated: '22 December 2026',
      privacyUpdated: '29 December 2026',
      privacy: ['or the Menu paid plan, Stripe', 'or the Menu paid plan:'],
    },
  } as const;

  it.each(['en', 'es'] as const)(
    'the terms have the section the plan page links (%s)',
    (locale) => {
      const terms = legalDocument('terms', OWNER, locale);
      const { heading, named, parts, updated } = PLAN[locale];
      expect(getOutline(terms.markdown).map((entry) => entry.id)).toContain(
        MENU_PLAN_TERMS_ANCHOR[locale],
      );
      const [before = '', after = ''] = terms.markdown.split(heading);
      expect(before.split('\n## ')[0]).toContain(named);
      const text = after.split('\n## ')[0];
      for (const part of parts) expect(text).toContain(part);
      expect(terms.updated).toBe(updated);
    },
  );

  it.each(['en', 'es'] as const)('the privacy policy names Stripe for the plan (%s)', (locale) => {
    const policy = legalDocument('privacy', OWNER, locale);
    for (const part of PLAN[locale].privacy) expect(policy.markdown).toContain(part);
    // The policy was last updated by the platform's change of name (29 December 2026).
    expect(policy.updated).toBe(PLAN[locale].privacyUpdated);
  });
});
