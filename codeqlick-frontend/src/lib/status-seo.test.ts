import { describe, expect, it } from 'vitest';
import { statusAlternates, statusOrigin, statusUrl } from './status-seo';

describe('the status page’s addresses (decision 151)', () => {
  it('lives on the status host next to the site’s', () => {
    expect(statusOrigin()).toBe('https://status.codeqlick.com');
    expect(statusUrl('es')).toBe('https://status.codeqlick.com/es');
  });

  it('is its own canonical, with both languages and x-default', () => {
    expect(statusAlternates('es')).toEqual({
      canonical: 'https://status.codeqlick.com/es',
      languages: {
        en: 'https://status.codeqlick.com/en',
        es: 'https://status.codeqlick.com/es',
        'x-default': 'https://status.codeqlick.com/en',
      },
    });
  });
});
