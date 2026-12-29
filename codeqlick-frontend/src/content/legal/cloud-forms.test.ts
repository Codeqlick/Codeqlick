import { describe, expect, it } from 'vitest';
import { cloudTermsDocument } from './cloud';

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
});
