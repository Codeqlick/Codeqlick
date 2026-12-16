import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import { setEmailKindAction } from './actions';

const api = vi.hoisted(() => ({ update: vi.fn(), updateMe: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`);
  },
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string) => key,
}));
vi.mock('@/lib/api/auth', () => ({ updatePreferences: api.update, updateMe: api.updateMe }));

describe('setEmailKindAction', () => {
  beforeEach(() => {
    api.update.mockReset();
  });

  it('sends only the switch that changed', async () => {
    api.update.mockResolvedValue({});
    expect(await setEmailKindAction('en', 'cloudForms', false)).toEqual({ ok: true });
    expect(api.update).toHaveBeenCalledWith({ emails: { cloudForms: false } });
    await setEmailKindAction('en', 'weeklyDigest', true);
    expect(api.update).toHaveBeenLastCalledWith({ emails: { weeklyDigest: true } });
  });

  it('never sends an unknown kind to the API', async () => {
    expect(await setEmailKindAction('en', 'isAdmin', true)).toEqual({
      ok: false,
      message: 'genericError',
    });
    expect(api.update).not.toHaveBeenCalled();
  });

  it('says it failed when the API does', async () => {
    api.update.mockRejectedValue(new ApiError(500));
    expect(await setEmailKindAction('es', 'cloudUsage', false)).toEqual({
      ok: false,
      message: 'genericError',
    });
  });

  it('sends a signed-out caller to sign in', async () => {
    api.update.mockRejectedValue(new ApiError(401));
    await expect(setEmailKindAction('es', 'cloudUsage', false)).rejects.toThrow(
      'redirect:/es/login',
    );
  });
});
