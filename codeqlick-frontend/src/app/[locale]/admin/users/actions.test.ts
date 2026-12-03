import { createTranslator } from 'use-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import { sendWeeklyDigestAction } from './actions';

const api = vi.hoisted(() => ({ digest: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('@/lib/api/users', () => ({ adminSendWeeklyDigest: api.digest }));
vi.mock('next-intl/server', () => ({
  getTranslations: async ({ locale, namespace }: { locale: 'en' | 'es'; namespace: string }) =>
    createTranslator({
      locale,
      messages: { en, es }[locale] as never,
      namespace: namespace as never,
    }),
}));

const idle = { status: 'idle' } as const;

beforeEach(() => api.digest.mockReset());

describe('sendWeeklyDigestAction', () => {
  it('confirms a sent summary', async () => {
    api.digest.mockResolvedValueOnce({ sent: true });
    const state = await sendWeeklyDigestAction('en', 'u1', idle, new FormData());
    expect(state).toEqual({ status: 'success', message: 'Summary sent.' });
  });

  it('says there is no news', async () => {
    api.digest.mockResolvedValueOnce({ sent: false, reason: 'no-news' });
    const state = await sendWeeklyDigestAction('en', 'u1', idle, new FormData());
    expect(state.message).toBe(en.Admin.users.digestNoNews);
  });

  it('says the client turned the summary off, in both languages', async () => {
    api.digest.mockResolvedValue({ sent: false, reason: 'opted-out' });
    const state = await sendWeeklyDigestAction('en', 'u1', idle, new FormData());
    expect(state).toEqual({ status: 'error', message: en.Admin.users.digestOptedOut });
    const spanish = await sendWeeklyDigestAction('es', 'u1', idle, new FormData());
    expect(spanish.message).toBe(es.Admin.users.digestOptedOut);
  });
});
