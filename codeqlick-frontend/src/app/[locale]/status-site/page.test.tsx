import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';

const state = vi.hoisted(() => ({ host: 'status.codeqlick.com', get: vi.fn() }));

vi.mock('next/headers', () => ({
  headers: async () => new Headers({ host: state.host }),
}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string) => key,
  setRequestLocale: () => undefined,
}));
vi.mock('@/components/cloud/PublicStatusPage', () => ({ PublicStatusPage: () => null }));
vi.mock('@/lib/api/cloud', () => ({ getPlatformPublicStatus: state.get }));

const { default: Page, generateMetadata } = await import('./page');

const status = {
  title: 'Codeqlick status',
  intro: null,
  teamName: 'Codeqlick',
  subscribe: true,
  platform: true,
  overall: 'operational',
  updatedAt: '2026-12-04T00:00:00.000Z',
  monitors: [],
  notices: [],
};
const params = Promise.resolve({ locale: 'es' });

describe('the status site’s page (decision 151)', () => {
  beforeEach(() => {
    state.host = 'status.codeqlick.com';
    state.get.mockReset().mockResolvedValue(status);
  });

  it('is indexable, canonical on the status host', async () => {
    const meta = await generateMetadata({ params });
    expect(meta.alternates?.canonical).toBe('https://status.codeqlick.com/es');
    expect(meta.alternates?.languages).toMatchObject({
      en: 'https://status.codeqlick.com/en',
      'x-default': 'https://status.codeqlick.com/en',
    });
    expect(meta.robots).toEqual({ index: true, follow: true });
    expect(meta.title).toEqual({ absolute: 'Codeqlick status · suffix' });
    expect(meta.description).toBe('overall.operational');
  });

  it('renders the shared page with the alias as its subscribe target', async () => {
    const element = (await Page({ params })) as { props: Record<string, unknown> };
    expect(element.props).toMatchObject({ status, locale: 'es', team: null });
  });

  it('is a 404 on any host but the status host', async () => {
    state.host = 'codeqlick.com';
    await expect(Page({ params })).rejects.toThrow('NEXT_NOT_FOUND');
    await expect(generateMetadata({ params })).rejects.toThrow('NEXT_NOT_FOUND');
    expect(state.get).not.toHaveBeenCalled();
  });

  it('is a 404 while the API answers 404, and rethrows other errors', async () => {
    state.get.mockImplementation(async () => {
      throw new ApiError(404, { title: 'Not found' });
    });
    await expect(Page({ params })).rejects.toThrow('NEXT_NOT_FOUND');
    state.get.mockImplementation(async () => {
      throw new ApiError(500, { title: 'Boom' });
    });
    await expect(Page({ params })).rejects.toThrow('Boom');
  });
});
