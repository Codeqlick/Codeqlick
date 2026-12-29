import { describe, expect, it } from 'vitest';
import { envSchema } from './env.schema.js';

/** The console is on the website itself (architecture 6.3.1): links in emails start there. */
describe('CLOUD_URL', () => {
  const base = envSchema.shape.CLOUD_URL;

  it('defaults to the website, not the old console host', () => {
    expect(base.parse(undefined)).toBe('https://codeqlick.com');
  });

  it('is whatever the environment says', () => {
    expect(base.parse('http://localhost:3000')).toBe('http://localhost:3000');
  });
});
