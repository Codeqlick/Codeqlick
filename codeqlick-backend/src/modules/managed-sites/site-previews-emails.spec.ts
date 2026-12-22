import { describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../../config/app-config.service.js';
import type { LeadsService } from '../leads/leads.service.js';
import type { MailService } from '../mail/mail.service.js';
import type { SiteBuilderClient } from './site-builder.client.js';
import type { SitePreviewsRepository } from './site-previews.repository.js';
import { SitePreviewsService } from './site-previews.service.js';

// The content parsing is not what is tested here: the "preview ready" email is.
vi.mock('./managed-sites.schemas.js', () => ({
  presetContent: (content: Record<string, unknown>) => content,
  siteContentSchema: { parse: (value: unknown) => value },
}));
vi.mock('./site-request.js', () => ({ contentFromRequest: (base: unknown) => base }));

describe('transactional emails of a lead (decision 156)', () => {
  const config = {
    jwtAccessSecret: 'test-secret-test-secret-test-secret-test-secret',
    publicApiUrl: 'https://api.codeqlick.com/v1',
    siteUrl: 'https://codeqlick.com',
    sitesPreviewDomain: 'demo.codeqlick.com',
    mailFrom: 'Codeqlick <hello@codeqlick.com>',
    isProduction: false,
    stripe: undefined,
  } as unknown as AppConfigService;

  it('the preview-ready email has no unsubscribe link, no header, and is sent to opted-out leads', async () => {
    const repository = {
      update: vi.fn(async () => undefined),
      finishBuild: vi.fn(async () => true),
      optedOutEmails: vi.fn(async () => new Set(['marta@example.com'])),
    };
    const builder = {
      presets: vi.fn(async () => [{ key: 'barber', content: {} }]),
      build: vi.fn(async () => ({ ok: true })),
    };
    const mail = { send: vi.fn(async (_message: unknown) => undefined) };
    const service = new SitePreviewsService(
      repository as unknown as SitePreviewsRepository,
      builder as unknown as SiteBuilderClient,
      mail as unknown as MailService,
      config,
      {} as LeadsService,
    );
    await (
      service as unknown as {
        build: (...args: unknown[]) => Promise<void>;
      }
    ).build(
      'lead-1',
      'slug-1',
      { preset: 'barber', business: { name: 'Peluquería Marta', city: 'Girona' } },
      { name: 'Marta', email: 'marta@example.com', locale: 'es' },
      true,
    );
    expect(mail.send).toHaveBeenCalledTimes(1);
    const message = mail.send.mock.calls[0]![0] as Record<string, string>;
    expect(message.to).toBe('marta@example.com');
    expect(message).not.toHaveProperty('listUnsubscribe');
    expect(message.text).not.toContain('/email/unsubscribe');
    expect(message.html).not.toContain('/email/unsubscribe');
    expect(repository.optedOutEmails).not.toHaveBeenCalled();
  });
});
