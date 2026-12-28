import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../../config/app-config.service.js';
import type { MailMessage, MailService } from '../mail/mail.service.js';
import { CloudBuilderWatchService } from './cloud-builder-watch.service.js';
import { builderProblem, builderState, SILENT_MS, WAITING_MS } from './cloud-builder-watch.js';
import type { CloudBuildsRepository } from './cloud-builds.repository.js';

const START = new Date('2026-12-28T10:00:00Z');
const after = (ms: number) => new Date(START.getTime() + ms);
const MINUTE = 60_000;

describe('builderProblem', () => {
  const base = { startedAt: START, lastSeenAt: null, oldestWaitingAt: null };

  it('counts the silence from the start until an agent calls', () => {
    expect(builderProblem({ ...base, now: after(SILENT_MS - 1) })).toBeNull();
    expect(builderProblem({ ...base, now: after(SILENT_MS) })).toBe('silent');
  });

  it('counts it from the last call afterwards', () => {
    const lastSeenAt = after(MINUTE);
    expect(builderProblem({ ...base, lastSeenAt, now: after(SILENT_MS) })).toBeNull();
    expect(builderProblem({ ...base, lastSeenAt, now: after(SILENT_MS + MINUTE) })).toBe('silent');
  });

  it('finds a build that waits too long even when the agent answers', () => {
    const now = after(WAITING_MS);
    expect(builderProblem({ ...base, lastSeenAt: now, oldestWaitingAt: START, now })).toBe(
      'waiting',
    );
    expect(builderProblem({ ...base, lastSeenAt: now, oldestWaitingAt: after(1), now })).toBeNull();
  });

  it('gives one word for the panel, the worst first', () => {
    const now = after(WAITING_MS);
    expect(builderState({ ...base, now: START })).toBe('unknown');
    expect(builderState({ ...base, lastSeenAt: START, now: START })).toBe('ok');
    expect(builderState({ ...base, lastSeenAt: now, oldestWaitingAt: START, now })).toBe('waiting');
    expect(builderState({ ...base, oldestWaitingAt: START, now })).toBe('silent');
  });
});

describe('CloudBuilderWatchService', () => {
  let sent: MailMessage[];
  let queue: { queued: number; running: number; oldestWaitingAt: Date | null };
  let send: ReturnType<typeof vi.fn>;
  let watch: CloudBuilderWatchService;

  const setup = (cloudBuilderToken: string | undefined = 'token') =>
    new CloudBuilderWatchService(
      { queue: () => Promise.resolve(queue) } as unknown as CloudBuildsRepository,
      { send } as unknown as MailService,
      {
        isTest: true,
        cloudBuilderToken,
        leadsNotifyTo: 'team@example.com',
        siteUrl: 'https://example.com',
      } as unknown as AppConfigService,
    );

  beforeEach(() => {
    sent = [];
    queue = { queued: 0, running: 0, oldestWaitingAt: null };
    send = vi.fn((message: MailMessage) => {
      sent.push(message);
      return Promise.resolve();
    });
    watch = setup();
    watch.seen(START);
  });

  it('emails a silent agent once, and once more when it is back', async () => {
    await watch.check(after(MINUTE));
    expect(sent).toHaveLength(0);
    await watch.check(after(SILENT_MS));
    await watch.check(after(SILENT_MS + MINUTE));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      to: 'team@example.com',
      subject: '[codeqlick] El servidor de compilación no responde',
    });
    expect(sent[0]?.text).toContain('systemctl status codeqlick-builder');

    watch.seen(after(SILENT_MS + 2 * MINUTE));
    await watch.check(after(SILENT_MS + 2 * MINUTE));
    await watch.check(after(SILENT_MS + 3 * MINUTE));
    expect(sent).toHaveLength(2);
    expect(sent[1]?.subject).toBe('[codeqlick] El servidor de compilación vuelve a funcionar');
  });

  it('tells a silence on top of a slow queue, and the end only once both are over', async () => {
    const now = after(WAITING_MS);
    queue = { queued: 2, running: 0, oldestWaitingAt: START };
    watch.seen(now);
    await watch.check(now);
    expect(sent[0]?.subject).toBe('[codeqlick] Las compilaciones esperan demasiado');
    await watch.check(after(WAITING_MS + SILENT_MS));
    expect(sent).toHaveLength(2);
    expect(sent[1]?.subject).toBe('[codeqlick] El servidor de compilación no responde');

    // The agent is back but the queue isn't: nothing yet, and a new silence is told again.
    watch.seen(after(WAITING_MS + SILENT_MS + MINUTE));
    await watch.check(after(WAITING_MS + SILENT_MS + MINUTE));
    expect(sent).toHaveLength(2);
    await watch.check(after(WAITING_MS + 2 * SILENT_MS + MINUTE));
    expect(sent).toHaveLength(3);

    queue = { queued: 0, running: 0, oldestWaitingAt: null };
    watch.seen(after(WAITING_MS + 3 * SILENT_MS));
    await watch.check(after(WAITING_MS + 3 * SILENT_MS));
    expect(sent).toHaveLength(4);
    expect(sent[3]?.subject).toContain('vuelve a funcionar');
  });

  it('does not email the queue that a silent agent leaves behind', async () => {
    await watch.check(after(SILENT_MS));
    queue = { queued: 1, running: 0, oldestWaitingAt: after(SILENT_MS) };
    await watch.check(after(SILENT_MS + WAITING_MS));
    expect(sent).toHaveLength(1);
  });

  it('tries again when the email fails, and never throws', async () => {
    send.mockRejectedValueOnce(new Error('SMTP down'));
    await expect(watch.check(after(SILENT_MS))).resolves.toBeUndefined();
    expect(sent).toHaveLength(0);
    await watch.check(after(SILENT_MS + MINUTE));
    expect(sent).toHaveLength(1);
  });

  it('reports the state for the panel, off without a token', async () => {
    queue = { queued: 1, running: 1, oldestWaitingAt: START };
    await expect(watch.report(after(MINUTE))).resolves.toEqual({
      state: 'ok',
      lastSeenAt: START.toISOString(),
      queued: 1,
      running: 1,
      oldestWaitingAt: START.toISOString(),
    });
    const off = new CloudBuilderWatchService(
      { queue: () => Promise.resolve(queue) } as unknown as CloudBuildsRepository,
      { send } as unknown as MailService,
      { isTest: true } as unknown as AppConfigService,
    );
    await expect(off.report()).resolves.toMatchObject({ state: 'off' });
  });
});
