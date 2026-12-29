import { describe, expect, it } from 'vitest';
import { cloudTermsDocument } from './cloud';
import { legalDocument } from './index';

const OWNER = { name: 'Ada Lovelace', taxId: '00000000T', address: 'Calle 1, Madrid' };

describe('the forms in the platform’s terms (architecture 4.13)', () => {
  // The API's Nginx writes the IP address of every request, a sent form included.
  it.each([
    ['es', 'No guardamos su IP junto al envío', 'registro de acceso del servidor, durante 14 días'],
    ['en', "We don't keep their IP with the submission", "server's access log, for 14 days"],
  ] as const)('say where the sender’s IP address stays (%s)', (locale, submission, log) => {
    const { markdown } = cloudTermsDocument(OWNER, locale, 'codeqlick.app');
    expect(markdown).toContain(`${submission}; `);
    expect(markdown).toContain(log);
    // The old sentence was not true.
    expect(markdown).not.toMatch(/No guardamos su IP\.|We don't keep their IP\./);
  });

  it.each([
    [
      'es',
      'Si activas la **analítica**',
      ['los eventos que tú definas', 'No usa cookies', 'durante 14 días', '365 días'],
    ],
    [
      'en',
      'If you turn on the **analytics**',
      ['the events you define', 'no cookies', 'for 14 days', '365 days'],
    ],
  ] as const)('say what the analytics keep and for how long (%s)', (locale, start, parts) => {
    const { markdown } = cloudTermsDocument(OWNER, locale, 'codeqlick.app');
    const paragraph = markdown.split('\n').find((line) => line.startsWith(start));
    for (const part of parts) expect(paragraph).toContain(part);
  });

  it('ask to accept them again because of it, and no longer say that they did not change', () => {
    const es = cloudTermsDocument(OWNER, 'es', 'codeqlick.app').markdown;
    const en = cloudTermsDocument(OWNER, 'en', 'codeqlick.app').markdown;
    expect(es).toContain('te pedimos que las aceptes de nuevo');
    expect(en).toContain('we ask you to accept them again');
    expect(es).not.toContain('no obliga a aceptarlas');
    expect(en).not.toContain("doesn't require accepting");
  });

  it.each([
    ['es', 'No guardamos tu dirección IP con la suscripción; solo queda en el registro'],
    ['en', "We don't keep your IP address with the subscription; it stays only in the server's"],
  ] as const)(
    'the privacy policy says it for the status pages’ subscribers (%s)',
    (locale, text) => {
      const { markdown } = legalDocument('privacy', OWNER, locale);
      expect(markdown).toContain(text);
      expect(markdown).not.toMatch(
        /No guardamos tu dirección IP\.|We don't keep your IP address\./,
      );
    },
  );
});
