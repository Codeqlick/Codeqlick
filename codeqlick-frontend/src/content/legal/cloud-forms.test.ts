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
  });

  it.each([
    ['es', 'Si activas la **analítica**', ['No usa cookies', 'durante 14 días', '365 días']],
    ['en', 'If you turn on the **analytics**', ['no cookies', 'for 14 days', '365 days']],
  ] as const)('say what the analytics keep and for how long (%s)', (locale, start, parts) => {
    const { markdown } = cloudTermsDocument(OWNER, locale, 'codeqlick.app');
    const paragraph = markdown.split('\n').find((line) => line.startsWith(start));
    for (const part of parts) expect(paragraph).toContain(part);
  });

  it.each([
    ['es', 'No guardamos tu dirección IP con la suscripción; solo queda en el registro'],
    ['en', "We don't keep your IP address with the subscription; it stays only in the server's"],
  ] as const)(
    'the privacy policy says it for the status pages’ subscribers (%s)',
    (locale, text) => {
      expect(legalDocument('privacy', OWNER, locale).markdown).toContain(text);
    },
  );
});
