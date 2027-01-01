import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import en from '@/messages/en.json';
import es from '@/messages/es.json';

const SCHEMAS = join(
  import.meta.dirname,
  '..',
  '..',
  '..',
  '..',
  'codeqlick-backend/src/modules/activity/activity.schemas.ts',
);

/** Without the API next to it (a frontend-only checkout) there is nothing to compare with. */
describe.skipIf(!existsSync(SCHEMAS) && !process.env.CI)('the activity log texts', () => {
  const actions = [
    ...new Set(
      [
        ...(existsSync(SCHEMAS) ? readFileSync(SCHEMAS, 'utf8') : '').matchAll(
          /'([a-z]+\.[a-z_]+)'/g,
        ),
      ].map((match) => match[1]!),
    ),
  ];

  it('reads the actions the API can record', () => {
    expect(actions.length).toBeGreaterThan(100);
  });

  it.each([
    ['en', en],
    ['es', es],
  ] as const)('has a text in %s for every action the API can record', (_locale, messages) => {
    const texts = messages.Admin.activity.actions as unknown as Record<
      string,
      Record<string, string>
    >;
    expect(
      actions.filter((action) => !texts[action.split('.')[0]!]?.[action.split('.')[1]!]),
    ).toEqual([]);
  });
});
