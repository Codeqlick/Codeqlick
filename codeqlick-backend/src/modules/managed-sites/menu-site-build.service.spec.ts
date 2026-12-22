import { Logger, NotFoundException } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MenuSiteBuildService } from './menu-site-build.service.js';

const NOW = new Date('2026-11-29T10:00:00Z');
const MINUTE = 60_000;

describe('MenuSiteBuildService (architecture 4.20, the debounced job)', () => {
  let repository: Record<string, ReturnType<typeof vi.fn>>;
  let sites: {
    lease: ReturnType<typeof vi.fn>;
    buildHolding: ReturnType<typeof vi.fn>;
    isBuilding: ReturnType<typeof vi.fn>;
  };
  const config = (nodeEnv: string) => ({ nodeEnv }) as never;

  beforeEach(() => {
    vi.useFakeTimers();
    repository = {
      dueMenuBuilds: vi.fn().mockResolvedValue([]),
      claimMenuBuild: vi.fn().mockResolvedValue(5),
    };
    sites = {
      lease: vi.fn((now: Date) => new Date(now.getTime() + 15 * MINUTE)),
      buildHolding: vi.fn().mockResolvedValue({ status: 'LIVE' }),
      isBuilding: vi.fn().mockReturnValue(false),
    };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const job = (nodeEnv = 'test') => {
    const service = new MenuSiteBuildService(repository as never, sites as never, config(nodeEnv));
    service.clock = () => NOW;
    return service;
  };
  const dueRow = (id: string, at = NOW) => ({ id, projectId: `p-${id}`, menuDirtyAt: at });

  it('claims up to 3 due sites with a lease 15 minutes ahead and builds each one holding it', async () => {
    repository.dueMenuBuilds!.mockResolvedValue([dueRow('a'), dueRow('b'), dueRow('c')]);
    expect(await job().tick(NOW)).toBe(3);
    expect(repository.dueMenuBuilds).toHaveBeenCalledWith(NOW, 30);
    const lease = new Date(NOW.getTime() + 15 * MINUTE);
    expect(repository.claimMenuBuild).toHaveBeenCalledWith('a', NOW, lease);
    expect(sites.buildHolding).toHaveBeenNthCalledWith(1, 'p-a', { lease, seq: 5 });
    expect(sites.buildHolding).toHaveBeenCalledTimes(3);
  });

  it('skips a site that another run or a save moved first', async () => {
    repository.dueMenuBuilds!.mockResolvedValue([dueRow('a'), dueRow('b')]);
    repository.claimMenuBuild!.mockResolvedValueOnce(null);
    expect(await job().tick(NOW)).toBe(1);
    expect(sites.buildHolding).toHaveBeenCalledTimes(1);
    expect(sites.buildHolding).toHaveBeenCalledWith('p-b', { lease: expect.any(Date), seq: 5 });
  });

  it('takes each lease from the clock when the site is claimed, not from the start of the tick', async () => {
    let clock = NOW.getTime();
    const service = job();
    service.clock = () => new Date(clock);
    repository.dueMenuBuilds!.mockResolvedValue([dueRow('a'), dueRow('b'), dueRow('c')]);
    // Every build takes 20 minutes: longer than a lease, so a lease taken at the start of the tick
    // would be over before the last site is even claimed.
    sites.buildHolding.mockImplementation(async () => {
      clock += 20 * MINUTE;
      return { status: 'LIVE' };
    });
    expect(await service.tick(NOW)).toBe(3);
    const claims = repository.claimMenuBuild!.mock.calls;
    expect(claims.map((call) => (call[2] as Date).getTime())).toEqual([
      NOW.getTime() + 15 * MINUTE,
      NOW.getTime() + 35 * MINUTE,
      NOW.getTime() + 55 * MINUTE,
    ]);
  });

  it('does not use a slot on a site this process is building, nor starve the healthy ones', async () => {
    const rows = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => dueRow(id));
    repository.dueMenuBuilds!.mockResolvedValue(rows);
    // Three sites are stuck being built (a slow build, a request's build): they are skipped...
    sites.isBuilding.mockImplementation((project: string) =>
      ['p-a', 'p-b', 'p-c'].includes(project),
    );
    expect(await job().tick(NOW)).toBe(3);
    // ...and the three after them still get their turn in the same tick.
    expect(sites.buildHolding.mock.calls.map((call) => call[0])).toEqual(['p-d', 'p-e', 'p-f']);
    expect(repository.claimMenuBuild).toHaveBeenCalledTimes(3);
  });

  it('does not read the status column: a site left BUILDING by a crash is claimed like any other', async () => {
    repository.dueMenuBuilds!.mockResolvedValue([dueRow('a')]);
    expect(await job().tick(NOW)).toBe(1);
    expect(repository.claimMenuBuild!.mock.calls[0]).toHaveLength(3);
  });

  it('goes on to the next site when a claim is lost, without it using a slot', async () => {
    repository.dueMenuBuilds!.mockResolvedValue(['a', 'b', 'c', 'd'].map((id) => dueRow(id)));
    repository.claimMenuBuild!.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
    expect(await job().tick(NOW)).toBe(2);
  });

  it('survives a build that throws: the lease stays and the next site still builds', async () => {
    repository.dueMenuBuilds!.mockResolvedValue([dueRow('a'), dueRow('b')]);
    sites.buildHolding.mockRejectedValueOnce(new Error('boom'));
    expect(await job().tick(NOW)).toBe(1);
    expect(sites.buildHolding).toHaveBeenCalledTimes(2);
  });

  it('skips quietly a site taken down since it was claimed, and builds the next one', async () => {
    const logged = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    repository.dueMenuBuilds!.mockResolvedValue([dueRow('a'), dueRow('b')]);
    sites.buildHolding.mockRejectedValueOnce(new NotFoundException('The website was taken down'));
    expect(await job().tick(NOW)).toBe(1);
    expect(sites.buildHolding).toHaveBeenCalledTimes(2);
    expect(logged).not.toHaveBeenCalled();

    // Any other failure is still logged.
    sites.buildHolding.mockRejectedValueOnce(new Error('boom'));
    await job().tick(NOW);
    expect(logged).toHaveBeenCalledTimes(1);
    logged.mockRestore();
  });

  it('never throws and does nothing while the previous tick is still running', async () => {
    let finish: () => void = () => undefined;
    repository.dueMenuBuilds!.mockResolvedValue([dueRow('a')]);
    sites.buildHolding.mockReturnValue(new Promise((resolve) => (finish = () => resolve({}))));
    const service = job();
    const first = service.tick(NOW);
    await vi.advanceTimersByTimeAsync(0);
    expect(await service.tick(NOW)).toBe(0);
    finish();
    expect(await first).toBe(1);
    repository.dueMenuBuilds!.mockRejectedValue(new Error('db down'));
    expect(await service.tick(NOW)).toBe(0);
  });

  it('first ticks a minute after start and then every 15 seconds; off in tests', async () => {
    const service = job('production');
    service.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(59_000);
    expect(repository.dueMenuBuilds).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(repository.dueMenuBuilds).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(repository.dueMenuBuilds).toHaveBeenCalledTimes(3);
    service.onApplicationShutdown();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(repository.dueMenuBuilds).toHaveBeenCalledTimes(3);

    repository.dueMenuBuilds!.mockClear();
    job('test').onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(repository.dueMenuBuilds).not.toHaveBeenCalled();
  });
});
