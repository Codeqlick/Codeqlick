import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/env', () => ({ env: { SITE_URL: 'https://codeqlick.com' } }));

const { webappHomeMetadata } = await import('./webapp-seo');

describe('a web app’s home metadata', () => {
  it('has its own title, description and address for previews, and is listed in both languages', () => {
    const meta = webappHomeMetadata('meetings', 'es', {
      title: 'Meetings — Codeqlick',
      description: 'Reuniones.',
    });
    expect(meta.openGraph).toMatchObject({
      title: 'Meetings — Codeqlick',
      description: 'Reuniones.',
      url: 'https://meetings.codeqlick.com/es',
      locale: 'es_ES',
    });
    expect(meta.alternates?.canonical).toBe('https://meetings.codeqlick.com/es');
    expect(meta.alternates?.languages).toMatchObject({ en: 'https://meetings.codeqlick.com/en' });
    expect(meta.robots).toEqual({ index: true, follow: true });
  });
});
