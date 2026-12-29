import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';

const state = vi.hoisted(() => ({ me: vi.fn(), usage: vi.fn() }));

vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string) => key,
  setRequestLocale: () => undefined,
}));
vi.mock('@/i18n/navigation', () => ({ Link: () => null }));
vi.mock('@/lib/api/cloud', () => ({ getCloudMe: state.me, getCloudUsage: state.usage }));
vi.mock('../../../actions', () => ({ removeMemberAction: () => undefined }));

const { default: Layout } = await import('./layout');

const me = {
  user: { id: 'u1', name: 'Ana', email: 'ana@example.com' },
  teams: [
    { id: 't1', slug: 'codeqlick', name: 'Codeqlick', role: 'OWNER', twoFactorBlocked: false },
  ],
};
const layout = (team: string) =>
  Layout({ children: 'page', params: Promise.resolve({ locale: 'es', team }) });

describe('the console’s team layout (architecture 6.2)', () => {
  beforeEach(() => {
    state.me.mockReset().mockResolvedValue(me);
    state.usage.mockReset().mockResolvedValue({ meters: [] });
  });

  it('renders the page for one of the person’s teams', async () => {
    await expect(layout('codeqlick')).resolves.toBeTruthy();
    expect(state.usage).toHaveBeenCalledWith('codeqlick');
  });

  it.each(['<slug-del-equipo>', 'Bad Slug', 'someone-else'])(
    'is the not-found page for a team the person is not in: %s',
    async (slug) => {
      await expect(layout(slug)).rejects.toThrow('NEXT_NOT_FOUND');
      expect(state.usage).not.toHaveBeenCalled();
    },
  );

  it('leaves the error to the page when the person’s teams cannot be read', async () => {
    state.me.mockRejectedValue(new ApiError(503, { title: 'Unavailable' }));
    await expect(layout('someone-else')).resolves.toBeTruthy();
  });
});
