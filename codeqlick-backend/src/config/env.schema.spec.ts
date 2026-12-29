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

/** The browser tests point the API at a fake GitHub; everywhere else it is the real one. */
describe('CLOUD_GITHUB_API_URL and CLOUD_GITHUB_URL', () => {
  it('default to GitHub itself', () => {
    expect(envSchema.shape.CLOUD_GITHUB_API_URL.parse(undefined)).toBe('https://api.github.com');
    expect(envSchema.shape.CLOUD_GITHUB_URL.parse(undefined)).toBe('https://github.com');
  });

  it('must be URLs', () => {
    expect(envSchema.shape.CLOUD_GITHUB_API_URL.safeParse('not a url').success).toBe(false);
  });
});
