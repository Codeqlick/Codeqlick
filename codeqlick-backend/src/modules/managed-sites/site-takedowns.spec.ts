import { Logger, NotFoundException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '../../common/types/auth-user.js';
import { ManagedSitesService } from './managed-sites.service.js';
import { SitePreviewsService } from './site-previews.service.js';
import { SiteTakedowns } from './site-takedowns.js';
import { ProjectsService } from '../projects/projects.service.js';

// The content parsing is not what is tested here: what happens around a takedown is.
vi.mock('./managed-sites.schemas.js', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  presetContent: (content: Record<string, unknown>) => content,
  siteContentSchema: { parse: (value: unknown) => value },
}));
vi.mock('./site-request.js', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  contentFromRequest: (base: unknown) => base,
}));

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

/** Lets every pending step of the mocked calls run. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const built = { ok: true as const, release: 'r1', ms: 1 };

/** What a promise is rejected with, caught at once so it can be asserted on later. */
const rejection = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: unknown) => error,
  );

describe('A managed website taken down while it is being built', () => {
  const actor = { id: 'admin-1' } as AuthUser;
  const row = {
    id: 'site-1',
    projectId: 'project-1',
    project: { id: 'project-1', name: 'Bar', client: { id: 'client-1', name: 'Marta' } },
    slug: 'bar',
    preset: 'barber',
    domain: null,
    domainState: null,
    content: {},
    menuId: null,
    menuMigratedAt: null,
    menuEnabled: false,
    newsEnabled: false,
    umamiWebsiteId: null,
    status: 'LIVE',
    domainCheckedAt: null,
    lastBuildAt: null,
    updatedAt: new Date('2026-12-01T00:00:00Z'),
  };

  let exists: boolean;
  const repository = {
    findProject: vi.fn(),
    findByProject: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
  };
  const builder = {
    build: vi.fn(),
    remove: vi.fn(),
    removeDraft: vi.fn(),
    takedowns: new SiteTakedowns(),
  };
  const forms = { get: vi.fn() };
  let service: ManagedSitesService;

  /** The statuses written by builds. */
  const saved = () =>
    repository.update.mock.calls.map((call) => (call[1] as { status?: string }).status);

  beforeEach(() => {
    vi.resetAllMocks();
    builder.takedowns = new SiteTakedowns();
    exists = true;
    repository.findProject.mockResolvedValue({ id: 'project-1', name: 'Bar' });
    repository.findByProject.mockImplementation(async () => (exists ? row : null));
    repository.update.mockImplementation(async (_id: string, data: object) => ({
      ...row,
      lastBuildError: null,
      release: null,
      ...data,
    }));
    repository.remove.mockImplementation(async () => {
      exists = false;
    });
    builder.build.mockResolvedValue(built);
    builder.remove.mockResolvedValue(undefined);
    builder.removeDraft.mockResolvedValue(undefined);
    forms.get.mockResolvedValue(null);
    service = new ManagedSitesService(
      repository as never,
      builder as never,
      forms as never,
      { record: vi.fn() } as never,
      { sitesPreviewDomain: 'demo.codeqlick.com' } as never,
      {} as never,
      {} as never,
      {} as never,
      { beforeSiteDeletion: vi.fn(), afterSiteDeletion: vi.fn() } as never,
    );
  });

  it('is not sent to the builder when it was removed while the build was being prepared', async () => {
    const preparing = deferred<null>();
    forms.get.mockReturnValueOnce(preparing.promise);
    const outcome = rejection(service.build('project-1'));
    await flush();
    await service.remove(actor, 'project-1');
    preparing.resolve(null);
    expect(await outcome).toBeInstanceOf(NotFoundException);
    expect(builder.build).not.toHaveBeenCalled();
    expect(saved()).toEqual(['BUILDING']);
  });

  it('is not sent to the builder when its whole project was deleted meanwhile', async () => {
    const projects = new ProjectsService(
      {
        findById: vi.fn(async () => ({ id: 'project-1', name: 'Bar', files: [] })),
        invoiceCount: vi.fn(async () => 0),
        siteSlugOf: vi.fn(async () => 'bar'),
        delete: repository.remove,
      } as never,
      {} as never,
      { record: vi.fn() } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      builder as never,
      { beforeProjectDeletion: vi.fn(), afterProjectDeletion: vi.fn() } as never,
    );
    const preparing = deferred<null>();
    forms.get.mockReturnValueOnce(preparing.promise);
    const outcome = rejection(service.build('project-1'));
    await flush();
    await projects.delete(actor, 'project-1');
    preparing.resolve(null);
    expect(await outcome).toBeInstanceOf(NotFoundException);
    expect(builder.remove).toHaveBeenCalledWith('bar');
    expect(builder.removeDraft).toHaveBeenCalledWith('bar');
    expect(builder.build).not.toHaveBeenCalled();
  });

  it('is not sent to the builder while its removal is still running', async () => {
    const preparing = deferred<null>();
    forms.get.mockReturnValueOnce(preparing.promise);
    const marking = deferred();
    builder.remove.mockReturnValueOnce(marking.promise);
    const outcome = rejection(service.build('project-1'));
    await flush();
    const removal = service.remove(actor, 'project-1');
    await flush();
    preparing.resolve(null);
    await flush();
    // It waits to know whether the removal worked.
    expect(builder.build).not.toHaveBeenCalled();
    marking.resolve();
    await removal;
    expect(await outcome).toBeInstanceOf(NotFoundException);
    expect(builder.build).not.toHaveBeenCalled();
  });

  it.each([
    ['worked', built],
    ['failed', { ok: false as const, error: 'The site was removed while it was being built' }],
  ])('saves nothing when it is removed during a build that %s', async (_label, result) => {
    const building = deferred<unknown>();
    builder.build.mockReturnValueOnce(building.promise);
    const outcome = rejection(service.build('project-1'));
    await flush();
    expect(builder.build).toHaveBeenCalledTimes(1);
    await service.remove(actor, 'project-1');
    building.resolve(result);
    expect(await outcome).toBeInstanceOf(NotFoundException);
    expect(saved()).toEqual(['BUILDING']);
  });

  it('saves nothing when the build ends while the removal is still running', async () => {
    const building = deferred<unknown>();
    builder.build.mockReturnValueOnce(building.promise);
    const marking = deferred();
    builder.remove.mockReturnValueOnce(marking.promise);
    const outcome = rejection(service.build('project-1'));
    await flush();
    const removal = service.remove(actor, 'project-1');
    await flush();
    building.resolve(built);
    await flush();
    expect(saved()).toEqual(['BUILDING']);
    marking.resolve();
    await removal;
    expect(await outcome).toBeInstanceOf(NotFoundException);
    expect(saved()).toEqual(['BUILDING']);
    // The removal may have reached the builder before this build did.
    expect(builder.remove).toHaveBeenCalledTimes(2);
  });

  it('drops the build waiting behind the running one', async () => {
    const building = deferred<unknown>();
    builder.build.mockReturnValueOnce(building.promise);
    const first = rejection(service.build('project-1'));
    const second = rejection(service.build('project-1'));
    await flush();
    await service.remove(actor, 'project-1');
    building.resolve(built);
    expect(await first).toBeInstanceOf(NotFoundException);
    expect(await second).toBeInstanceOf(NotFoundException);
    expect(builder.build).toHaveBeenCalledTimes(1);
  });

  it.each(['remove', 'removeDraft'] as const)(
    'builds as before when builder.%s fails and the site stays',
    async (step) => {
      builder[step].mockRejectedValueOnce(new Error('builder down'));
      await expect(service.remove(actor, 'project-1')).rejects.toThrow('builder down');
      expect(repository.remove).not.toHaveBeenCalled();
      await expect(service.build('project-1')).resolves.toMatchObject({ status: 'LIVE' });
      expect(builder.build).toHaveBeenCalledTimes(1);
    },
  );

  it('saves a build that was running through a removal that failed', async () => {
    const building = deferred<unknown>();
    builder.build.mockReturnValueOnce(building.promise);
    const build = service.build('project-1');
    await flush();
    builder.remove.mockRejectedValueOnce(new Error('builder down'));
    await expect(service.remove(actor, 'project-1')).rejects.toThrow('builder down');
    building.resolve(built);
    await expect(build).resolves.toMatchObject({ status: 'LIVE' });
  });

  it('builds a site the project gets after the removal', async () => {
    await service.remove(actor, 'project-1');
    exists = true;
    await expect(service.build('project-1')).resolves.toMatchObject({ status: 'LIVE' });
    expect(builder.build).toHaveBeenCalledTimes(1);
  });
});

describe('A website preview taken down while it is being built', () => {
  const request = { preset: 'barber', business: { name: 'Marta', city: 'Girona' } };
  const person = { name: 'Marta', email: 'marta@example.com', locale: 'es' as const };

  let lead: { id: string; previewSlug: string; previewStatus: string };
  const repository = { find: vi.fn(), update: vi.fn(), finishBuild: vi.fn() };
  const builder = { presets: vi.fn(), build: vi.fn(), remove: vi.fn() };
  const mail = { send: vi.fn() };
  const config = {
    isProduction: false,
    sitesPreviewDomain: 'demo.codeqlick.com',
    siteUrl: 'https://codeqlick.com',
    mailFrom: 'Codeqlick <hello@codeqlick.com>',
    stripe: undefined,
  };
  let service: SitePreviewsService;

  const start = () => service.start('lead-1', 'marta-abc123', request as never, person);

  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    config.isProduction = false;
    lead = { id: 'lead-1', previewSlug: 'marta-abc123', previewStatus: 'BUILDING' };
    repository.find.mockImplementation(async () => ({ ...lead }));
    repository.update.mockImplementation(async (_id: string, data: object) => {
      Object.assign(lead, data);
    });
    // As the repository's where clause (checked against PostgreSQL in the e2e tests).
    repository.finishBuild.mockImplementation(async (_id: string, slug: string, data: object) => {
      if (lead.previewSlug !== slug || lead.previewStatus === 'REMOVED') return false;
      Object.assign(lead, data);
      return true;
    });
    builder.presets.mockResolvedValue([{ key: 'barber', content: {} }]);
    builder.build.mockResolvedValue(built);
    builder.remove.mockResolvedValue(undefined);
    mail.send.mockResolvedValue(undefined);
    service = new SitePreviewsService(
      repository as never,
      builder as never,
      mail as never,
      config as never,
      {} as never,
    );
  });

  it('is not sent to the builder when it was removed while the build was being prepared', async () => {
    const preparing = deferred<unknown>();
    builder.presets.mockReturnValueOnce(preparing.promise);
    start();
    await service.remove('lead-1');
    preparing.resolve([{ key: 'barber', content: {} }]);
    await flush();
    expect(builder.build).not.toHaveBeenCalled();
    expect(lead.previewStatus).toBe('REMOVED');
    expect(mail.send).not.toHaveBeenCalled();
  });

  it.each([
    ['works', built],
    ['fails', { ok: false as const, error: 'The site was removed while it was being built' }],
  ])(
    'stays removed, with no email, when it is removed during a build that %s',
    async (_, result) => {
      const building = deferred<unknown>();
      builder.build.mockReturnValueOnce(building.promise);
      start();
      await flush();
      expect(builder.build).toHaveBeenCalledTimes(1);
      await service.remove('lead-1');
      building.resolve(result);
      await flush();
      expect(lead.previewStatus).toBe('REMOVED');
      expect(mail.send).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['is served', true],
    ['is never served', false],
  ])(
    'stays removed, with no email, when it is removed while going live and then %s',
    async (_, served) => {
      config.isProduction = true;
      const goingLive = deferred<boolean>();
      vi.spyOn(service, 'waitLive').mockReturnValue(goingLive.promise);
      start();
      await flush();
      await service.remove('lead-1');
      goingLive.resolve(served);
      await flush();
      expect(lead.previewStatus).toBe('REMOVED');
      expect(mail.send).not.toHaveBeenCalled();
    },
  );

  it('builds and emails as before after a removal the builder refused', async () => {
    builder.remove.mockRejectedValueOnce(new Error('builder down'));
    await expect(service.remove('lead-1')).rejects.toThrow('builder down');
    expect(lead.previewStatus).toBe('BUILDING');
    start();
    await flush();
    expect(builder.build).toHaveBeenCalledTimes(1);
    expect(lead.previewStatus).toBe('READY');
    expect(mail.send).toHaveBeenCalledTimes(1);
  });

  it('does not stay BUILDING when the removal that dropped its build then fails', async () => {
    const preparing = deferred<unknown>();
    builder.presets.mockReturnValueOnce(preparing.promise);
    const marking = deferred();
    builder.remove.mockReturnValueOnce(marking.promise);
    start();
    const removal = rejection(service.remove('lead-1'));
    await flush();
    preparing.resolve([{ key: 'barber', content: {} }]);
    await flush();
    marking.reject(new Error('builder down'));
    expect(await removal).toMatchObject({ message: 'builder down' });
    expect(builder.build).not.toHaveBeenCalled();
    expect(lead.previewStatus).not.toBe('BUILDING');
  });
});
