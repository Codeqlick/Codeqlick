import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import { deleteAccountAction } from './account-actions';

const api = vi.hoisted(() => ({ deleteMe: vi.fn() }));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`);
  },
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string) => key,
}));
vi.mock('@/lib/api/auth', () => ({ deleteMe: api.deleteMe }));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('next/headers', () => ({
  cookies: async () => ({ delete: () => undefined, set: () => undefined }),
  headers: async () => new Headers(),
}));

const form = () => {
  const data = new FormData();
  data.set('password', 'a-password');
  data.set('confirm', 'on');
  return data;
};

beforeEach(() => {
  api.deleteMe.mockReset();
});

describe('deleting an account with Menu’s paid plan (architecture 4.20, 3e)', () => {
  const run = () => deleteAccountAction('es', { status: 'idle' }, form());

  it('says nothing was deleted when the plan could not be cancelled', async () => {
    api.deleteMe.mockRejectedValue(
      new ApiError(503, {
        title: 'Service Unavailable',
        detail: "We couldn't cancel your paid plan. Try again later",
      }),
    );
    expect(await run()).toEqual({ status: 'error', message: 'deletePlanFailed' });
  });

  it('does not blame the plan when the API can’t be reached', async () => {
    api.deleteMe.mockRejectedValue(
      new ApiError(503, { title: 'Service Unavailable', detail: 'API unreachable: timeout' }),
    );
    expect(await run()).toEqual({ status: 'error', message: 'genericError' });
  });
});
