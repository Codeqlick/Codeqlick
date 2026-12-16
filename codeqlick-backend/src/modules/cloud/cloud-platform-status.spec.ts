import { fakeEmailPreferences } from '../../../test/email-preferences-fake.js';
import { NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../../config/app-config.service.js';
import type { MailService } from '../mail/mail.service.js';
import type { CloudMonitorsRepository } from './cloud-monitors.repository.js';
import { CloudMonitorsService } from './cloud-monitors.service.js';
import type { CloudNotificationsService } from './cloud-notifications.service.js';
import type { CloudStatusNoticesRepository } from './cloud-status-notices.repository.js';
import type { CloudTeamsService } from './cloud-teams.service.js';

const now = new Date('2026-12-04T12:00:00Z');
const PLATFORM = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

function page(teamId: string, slug: string) {
  return {
    id: `page-${slug}`,
    teamId,
    enabled: true,
    title: 'Status',
    intro: null,
    items: [],
    subscriptions: false,
    team: { id: teamId, name: slug, slug, plan: 'FREE' },
  };
}

describe('Platform status page (decision 151)', () => {
  let repository: Record<string, ReturnType<typeof vi.fn>>;
  let platformId: string | undefined;
  let service: CloudMonitorsService;

  beforeEach(() => {
    platformId = PLATFORM;
    repository = {
      publicPage: vi.fn((slug: string) =>
        Promise.resolve(slug === 'other' ? page(OTHER, 'other') : page(PLATFORM, 'codeqlick')),
      ),
      publicPageByTeamId: vi.fn((id: string) =>
        Promise.resolve(id === PLATFORM ? page(PLATFORM, 'codeqlick') : null),
      ),
      monitorsByIds: vi.fn().mockResolvedValue([]),
      eventsSince: vi.fn().mockResolvedValue([]),
      countSubscribers: vi.fn().mockResolvedValue(0),
    };
    const notices = {
      maintenanceSince: vi.fn().mockResolvedValue([]),
      publicNotices: vi.fn().mockResolvedValue([]),
    };
    const config = {
      isTest: true,
      get cloudPlatformTeamId() {
        return platformId;
      },
    } as unknown as AppConfigService;
    service = new CloudMonitorsService(
      repository as unknown as CloudMonitorsRepository,
      notices as unknown as CloudStatusNoticesRepository,
      {} as CloudTeamsService,
      {} as MailService,
      config,
      {} as CloudNotificationsService,
      fakeEmailPreferences(),
    );
  });

  it('answers 404 without looking anything up when the variable is empty', async () => {
    platformId = undefined;
    await expect(service.platformStatus(now)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.platformBadge()).rejects.toBeInstanceOf(NotFoundException);
    expect(repository.publicPageByTeamId).not.toHaveBeenCalled();
    expect(repository.publicPage).not.toHaveBeenCalled();
  });

  it('answers 404 when the team is missing or its page is not enabled', async () => {
    platformId = 'no-such-team';
    await expect(service.platformStatus(now)).rejects.toBeInstanceOf(NotFoundException);
    platformId = PLATFORM;
    repository.publicPageByTeamId!.mockResolvedValueOnce(null); // enabled: true is in the query
    await expect(service.platformStatus(now)).rejects.toBeInstanceOf(NotFoundException);
    expect(repository.publicPage).not.toHaveBeenCalled(); // never by slug
  });

  it('returns the page found by id, with platform true and no id', async () => {
    const status = await service.platformStatus(now);
    expect(repository.publicPageByTeamId).toHaveBeenCalledWith(PLATFORM);
    expect(status).toMatchObject({ platform: true, teamName: 'codeqlick', overall: 'unknown' });
    expect(JSON.stringify(status)).not.toContain(PLATFORM);
    // Same cached value as the route by slug, and the same badge.
    expect(await service.publicStatus('codeqlick', now)).toBe(status);
    expect(await service.platformBadge()).toContain('<svg');
  });

  it('drops the alias cache when the team forgets its status by slug', async () => {
    await service.platformStatus(now);
    await service.platformStatus(now);
    expect(repository.monitorsByIds).toHaveBeenCalledTimes(1); // built once, then cached
    service.forgetStatus('codeqlick');
    await service.platformStatus(now);
    expect(repository.monitorsByIds).toHaveBeenCalledTimes(2);
  });

  it('does not let a team whose slug is `platform` take the alias, nor the alias its page', async () => {
    repository.publicPage!.mockImplementation((slug: string) =>
      Promise.resolve(slug === 'platform' ? page(OTHER, 'platform') : null),
    );
    const stranger = await service.publicStatus('platform', now);
    expect(stranger.platform).toBe(false);
    const alias = await service.platformStatus(now);
    expect(alias.platform).toBe(true);
    expect(alias.teamName).toBe('codeqlick');
    expect(repository.publicPageByTeamId).toHaveBeenCalledWith(PLATFORM);
    expect(repository.publicPageByTeamId).not.toHaveBeenCalledWith(OTHER);
  });

  it('does not answer the alias with a cached entry of another team under the same slug', async () => {
    service['cache'].set('codeqlick', {
      at: now.getTime(),
      teamId: OTHER,
      value: { teamName: 'stale', platform: false } as never,
    });
    const alias = await service.platformStatus(now);
    expect(alias.teamName).toBe('codeqlick');
    expect(alias.platform).toBe(true);
    expect(repository.monitorsByIds).toHaveBeenCalledTimes(1);
  });

  it('flags only the platform team in the route by slug', async () => {
    expect((await service.publicStatus('codeqlick', now)).platform).toBe(true);
    expect((await service.publicStatus('other', now)).platform).toBe(false);
    platformId = undefined;
    service['cache'].clear();
    expect((await service.publicStatus('codeqlick', now)).platform).toBe(false);
  });
});
