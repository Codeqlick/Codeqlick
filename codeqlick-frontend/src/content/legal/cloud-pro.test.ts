import { describe, expect, it } from 'vitest';
import { getOutline } from '@/lib/markdown-outline';
import { CLOUD_PRO_TERMS_ANCHOR } from './anchors';
import { cloudTermsDocument } from './cloud';
import { legalDocument } from './index';

const OWNER = { name: 'Ada Lovelace', taxId: '00000000T', address: 'Calle 1, Madrid' };

describe('the PRO plan in the legal texts (architecture 4.13)', () => {
  const PLAN = {
    es: {
      heading: '## Plan PRO',
      parts: [
        'más el IVA',
        'sin permanencia',
        'Gestionar la suscripción',
        'no se borra nada',
        'solo lectura',
        'deja de aceptar conexiones',
        'sin reembolso',
        'la parte del mes que no hayas usado',
        '14 días',
        'un mes de antelación',
      ],
      privacy: 'Plan PRO de Codeqlick Cloud',
    },
    en: {
      heading: '## PRO plan',
      parts: [
        'plus VAT',
        'no minimum term',
        'Manage the subscription',
        'nothing is deleted',
        'read-only',
        'stops accepting connections',
        'without a refund',
        "the part of the month you haven't used",
        '14 days',
        'one month before',
      ],
      privacy: 'Codeqlick Cloud’s PRO plan',
    },
  } as const;

  it.each(['en', 'es'] as const)('says how it is paid, cancelled and refunded (%s)', (locale) => {
    const { markdown } = cloudTermsDocument(OWNER, locale, 'codeqlick.app');
    expect(getOutline(markdown).map((entry) => entry.id)).toContain(CLOUD_PRO_TERMS_ANCHOR[locale]);
    const section = markdown.split(PLAN[locale].heading)[1]!.split('\n## ')[0]!;
    for (const part of PLAN[locale].parts) expect(section).toContain(part);
  });

  it.each(['en', 'es'] as const)('names Stripe for it in the privacy policy (%s)', (locale) => {
    const { markdown } = legalDocument('privacy', OWNER, locale);
    expect(markdown.replaceAll("'", '’')).toContain(PLAN[locale].privacy);
  });
});
