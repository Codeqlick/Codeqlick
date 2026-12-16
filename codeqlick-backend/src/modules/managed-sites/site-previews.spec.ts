import { describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../../config/app-config.service.js';
import type { LeadsService } from '../leads/leads.service.js';
import type { MailService } from '../mail/mail.service.js';
import { verifyUnsubscribeToken } from '../auth/unsubscribe-token.js';
import type { SiteBuilderClient } from './site-builder.client.js';
import type { SitePreviewsRepository } from './site-previews.repository.js';
import { SitePreviewsService, previewSlugOf } from './site-previews.service.js';

describe('previewSlugOf', () => {
  it('is the business label and six random characters, within 40', () => {
    expect(previewSlugOf('Peluquería Marta', Buffer.from([0, 1, 2, 3, 4, 35]))).toBe(
      'peluqueria-marta-abcde9',
    );
    const long = previewSlugOf('Restaurante Asador de la Abuela Lola y Familia');
    expect(long.length).toBeLessThanOrEqual(40);
    expect(long).toMatch(/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/);
    expect(previewSlugOf('¡¡¡')).toMatch(/^web-[a-z0-9]{6}$/);
  });
});

describe('SitePreviewsService.sendFollowUps (decision 156)', () => {
  const secret = 'test-secret-test-secret-test-secret-test-secret';
  const config = {
    jwtAccessSecret: secret,
    publicApiUrl: 'https://api.codeqlick.com/v1',
    siteUrl: 'https://codeqlick.com',
    sitesPreviewDomain: 'demo.codeqlick.com',
    stripe: undefined,
  } as unknown as AppConfigService;
  const lead = (id: string, email: string) => ({
    id,
    name: 'Marta',
    email,
    company: 'Peluquería Marta',
    locale: 'ES' as const,
    previewSlug: `slug-${id}`,
    followUpOn: null,
  });

  function setup(due: ReturnType<typeof lead>[], optedOut: string[]) {
    const repository = {
      followUpsDue: vi.fn(async () => due),
      optedOutEmails: vi.fn(async () => new Set(optedOut)),
      update: vi.fn(async (_id: string, _data: unknown) => undefined),
    };
    const mail = { send: vi.fn(async (_message: unknown) => undefined) };
    const service = new SitePreviewsService(
      repository as unknown as SitePreviewsRepository,
      {} as SiteBuilderClient,
      mail as unknown as MailService,
      config,
      {} as LeadsService,
    );
    return { repository, mail, service };
  }

  it('skips an address that opted out through another lead (any letter case) and stamps nothing', async () => {
    const { repository, mail, service } = setup(
      [lead('a', 'Marta@Example.com'), lead('b', 'other@example.com')],
      ['marta@example.com'],
    );
    await service.sendFollowUps();
    expect(repository.optedOutEmails).toHaveBeenCalledWith([
      'Marta@Example.com',
      'other@example.com',
    ]);
    expect(mail.send).toHaveBeenCalledTimes(1);
    expect(mail.send.mock.calls[0]![0]).toMatchObject({ to: 'other@example.com' });
    expect(repository.update).toHaveBeenCalledTimes(1);
    expect(repository.update.mock.calls[0]![0]).toBe('b');
  });

  it('carries the footer link and the one-click headers, and no settings link', async () => {
    const { mail, service } = setup([lead('lead-1', 'marta@example.com')], []);
    await service.sendFollowUps();
    const message = mail.send.mock.calls[0]![0] as unknown as {
      listUnsubscribe: string;
      text: string;
      html: string;
    };
    expect(message.listUnsubscribe).toMatch(
      /^https:\/\/api\.codeqlick\.com\/v1\/email\/unsubscribe\?token=/,
    );
    const token = decodeURIComponent(message.listUnsubscribe.split('token=')[1]!);
    expect(verifyUnsubscribeToken(token, secret)).toEqual({
      leadId: 'lead-1',
      kind: 'lead-follow-up',
    });
    expect(message.text).toContain(
      `https://codeqlick.com/es/email/unsubscribe?token=${encodeURIComponent(token)}`,
    );
    expect(message.html).toContain('/es/email/unsubscribe?token=');
    expect(message.text).not.toContain('/notifications');
    expect(message.html).not.toContain('/notifications');
  });
});
