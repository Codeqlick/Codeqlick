import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';

const state = vi.hoisted(() => ({ get: vi.fn() }));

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
vi.mock('@/lib/api/cloud', () => ({ getCloudPublicStatus: state.get }));

const { default: Page, generateMetadata } = await import('./page');

const status = {
  title: 'Team status',
  intro: 'Hello',
  teamName: 'Team',
  subscribe: false,
  platform: false,
  overall: 'operational',
  updatedAt: '2026-12-04T00:00:00.000Z',
  monitors: [],
  notices: [],
};
const params = Promise.resolve({ locale: 'en', team: 'acme' });

describe('a team’s public status page', () => {
  beforeEach(() => {
    state.get.mockReset().mockResolvedValue(status);
  });

  it('is canonical on the console’s host for an ordinary team', async () => {
    const meta = await generateMetadata({ params });
    expect(meta.alternates?.canonical).toBe('https://cloud.codeqlick.com/en/status/acme');
    expect(meta.alternates?.languages).toMatchObject({
      es: 'https://cloud.codeqlick.com/es/status/acme',
    });
    expect(meta.description).toBe('Hello');
  });

  it('points to the status host when it is the platform’s (decision 151), without redirecting', async () => {
    state.get.mockResolvedValue({ ...status, platform: true });
    const meta = await generateMetadata({ params });
    expect(meta.alternates?.canonical).toBe('https://status.codeqlick.com/en');
    expect(meta.alternates?.languages).toMatchObject({
      es: 'https://status.codeqlick.com/es',
      'x-default': 'https://status.codeqlick.com/en',
    });
    const element = (await Page({ params })) as { props: Record<string, unknown> };
    expect(element.props).toMatchObject({ team: 'acme', locale: 'en' });
  });

  it('is a 404 for a bad slug', async () => {
    await expect(
      Page({ params: Promise.resolve({ locale: 'en', team: 'Bad Slug' }) }),
    ).rejects.toThrow('NEXT_NOT_FOUND');
    expect(state.get).not.toHaveBeenCalled();
  });

  it('is a 404 for a team the API does not know', async () => {
    state.get.mockImplementation(async () => {
      throw new ApiError(404, { title: 'Not found' });
    });
    await expect(Page({ params })).rejects.toThrow('NEXT_NOT_FOUND');
  });
});
