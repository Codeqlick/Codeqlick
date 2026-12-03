import { UnauthorizedException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { AuthController } from './auth.controller.js';
import { preferencesSchema } from './auth.schemas.js';
import type { AuthService } from './auth.service.js';
import type { CaptchaService } from './captcha.service.js';
import type { EmailPreferencesService } from './email-preferences.service.js';

const user = { id: 'u1' } as never;

function controller(active: boolean) {
  const emailPreferences = {
    settings: vi.fn(() => Promise.resolve({ locale: 'en', emails: {} })),
    update: vi.fn(() => Promise.resolve({ locale: 'en', emails: {} })),
  };
  const auth = {
    assertActive: vi.fn(() =>
      active
        ? Promise.resolve()
        : Promise.reject(new UnauthorizedException('Account not available')),
    ),
  };
  const instance = new AuthController(
    auth as unknown as AuthService,
    {} as CaptchaService,
    emailPreferences as unknown as EmailPreferencesService,
  );
  return { instance, emailPreferences };
}

describe('GET / PATCH /auth/preferences with a deactivated account', () => {
  it('answers 401 and neither reads nor changes anything', async () => {
    const { instance, emailPreferences } = controller(false);
    await expect(instance.preferences(user)).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(
      instance.updatePreferences(user, { emails: { cloudUsage: false } }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(emailPreferences.settings).not.toHaveBeenCalled();
    expect(emailPreferences.update).not.toHaveBeenCalled();
  });

  it('works for an active account', async () => {
    const { instance, emailPreferences } = controller(true);
    await instance.preferences(user);
    await instance.updatePreferences(user, { emails: { cloudUsage: false } });
    expect(emailPreferences.settings).toHaveBeenCalledWith('u1');
    expect(emailPreferences.update).toHaveBeenCalledWith('u1', { cloudUsage: false });
  });
});

describe('preferencesSchema', () => {
  it('accepts known kinds, partial or empty', () => {
    expect(preferencesSchema.safeParse({ emails: {} }).success).toBe(true);
    expect(
      preferencesSchema.safeParse({ emails: { weeklyDigest: false, cloudBuilds: true } }).success,
    ).toBe(true);
  });

  it('rejects unknown kinds, non-booleans and unknown top-level fields', () => {
    expect(preferencesSchema.safeParse({ emails: { cloudNews: false } }).success).toBe(false);
    expect(preferencesSchema.safeParse({ emails: { cloudUsage: 'no' } }).success).toBe(false);
    expect(preferencesSchema.safeParse({ emails: {}, extra: 1 }).success).toBe(false);
    expect(preferencesSchema.safeParse({}).success).toBe(false);
  });
});
