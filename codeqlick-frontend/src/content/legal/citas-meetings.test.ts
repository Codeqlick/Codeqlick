import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { legalDocument } from './index';

const OWNER = { name: 'Owner Name' };
const REPO = join(import.meta.dirname, '../../../..');

/** The policy's text of one section, up to the next heading. */
function section(locale: 'es' | 'en', heading: string): string {
  const [, after = ''] = legalDocument('privacy', OWNER, locale).markdown.split(`${heading}\n`);
  return after.split('\n## ')[0] ?? '';
}

describe('Citas and Meetings in the privacy policy (architecture 4.8 and 4.9)', () => {
  it.each([
    [
      'es',
      '## Citas',
      [
        'encargado del tratamiento',
        'teléfono',
        'nota',
        'avisar al otro',
        'hasta 12 meses',
        '14 días',
      ],
    ],
    [
      'en',
      '## Citas',
      ['as processor', 'phone', 'note', 'tell the other person', 'up to 12 months', '14 days'],
    ],
    [
      'es',
      '## Meetings: videollamadas',
      ['no se graban', 'ni guarda un registro', 'dirección IP', '14 días'],
    ],
    ['en', '## Meetings: video calls', ['not recorded', 'keeps no log', 'IP address', '14 days']],
  ] as const)('says what is kept and for how long (%s, %s)', (locale, heading, parts) => {
    const text = section(locale, heading);
    for (const part of parts) expect(text).toContain(part);
    expect(text).not.toContain('CONTACT_EMAIL');
  });

  it('keeps its promises: the 12 months and the relay without a log', () => {
    const service = readFileSync(
      join(REPO, 'codeqlick-backend/src/modules/citas/citas.service.ts'),
      'utf8',
    );
    expect(service).toMatch(/KEEP_APPOINTMENTS_DAYS = 365;/);
    const compose = readFileSync(join(REPO, 'docker-compose.prod.yml'), 'utf8');
    const relay = /\n {2}coturn:\r?\n([\s\S]*?)\n {2}[a-z]/.exec(compose)?.[1] ?? '';
    expect(relay).toMatch(/logging:\r?\n {6}driver: none\r?\n/);
  });
});
