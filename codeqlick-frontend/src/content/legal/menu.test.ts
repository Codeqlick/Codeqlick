import { describe, expect, it } from 'vitest';
import { legalDocument } from './index';

const OWNER = { name: 'Owner Name' };

describe('the Menu section of the terms (architecture 4.20)', () => {
  it.each([
    ['es', '## Menu (cartas y catálogos)', 'alérgenos', 'suspender', 'aunque no compre nada'],
    ['en', '## Menu (menus and catalogues)', 'allergen', 'suspend', 'even if they buy nothing'],
  ] as const)('covers allergens and suspension, also without buying (%s)', (locale, ...texts) => {
    const terms = legalDocument('terms', OWNER, locale).markdown;
    for (const text of texts) expect(terms).toContain(text);
  });
});
