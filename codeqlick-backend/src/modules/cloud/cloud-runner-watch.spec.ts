import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfigService } from '../../config/app-config.service.js';
import type { MailMessage, MailService } from '../mail/mail.service.js';
import {
  INSTANCE_DOWN_MS,
  RUNNER_SILENT_MS,
  runnerProblem,
  runnerState,
  type RunnerReading,
} from './cloud-runner-watch.js';
import { CloudRunnerWatchService } from './cloud-runner-watch.service.js';
import type { CloudRunnersRepository, RunnerWithInstances } from './cloud-runners.repository.js';

const START = new Date('2026-12-31T10:00:00Z');
const after = (ms: number) => new Date(START.getTime() + ms);
const MINUTE = 60_000;

const base: RunnerReading = {
  now: START,
  apiStartedAt: START,
  trusted: true,
  trustedAt: START,
  lastSeenAt: null,
  instances: [],
};

describe('runnerProblem', () => {
  it('counts the silence from the trust or the API start until it calls', () => {
    expect(runnerProblem({ ...base, now: after(RUNNER_SILENT_MS - 1) })).toBeNull();
    expect(runnerProblem({ ...base, now: after(RUNNER_SILENT_MS) })).toBe('silent');
    // The API started late: the time before doesn't count.
    expect(
      runnerProblem({ ...base, apiStartedAt: after(10 * MINUTE), now: after(12 * MINUTE) }),
    ).toBeNull();
  });

  it('counts it from the last call afterwards', () => {
    const lastSeenAt = after(2 * MINUTE);
    expect(
      runnerProblem({ ...base, lastSeenAt, now: after(2 * MINUTE + RUNNER_SILENT_MS - 1) }),
    ).toBeNull();
    expect(runnerProblem({ ...base, lastSeenAt, now: after(2 * MINUTE + RUNNER_SILENT_MS) })).toBe(
      'silent',
    );
  });

  it('never has a problem for a machine that is not trusted', () => {
    expect(runnerProblem({ ...base, trusted: false, now: after(60 * MINUTE) })).toBeNull();
  });

  it('finds an app that has not run for 5 minutes, while the machine calls', () => {
    const now = after(INSTANCE_DOWN_MS);
    const reading = { ...base, now, lastSeenAt: now };
    expect(
      runnerProblem({ ...reading, instances: [{ running: false, notRunningSince: START }] }),
    ).toBe('instances');
    expect(
      runnerProblem({ ...reading, instances: [{ running: false, notRunningSince: after(1) }] }),
    ).toBeNull();
    expect(
      runnerProblem({ ...reading, instances: [{ running: true, notRunningSince: START }] }),
    ).toBeNull();
  });

  it("doesn't count the API's own downtime against an app", () => {
    const now = after(INSTANCE_DOWN_MS + MINUTE);
    const reading = {
      ...base,
      now,
      lastSeenAt: now,
      apiStartedAt: after(MINUTE * 3),
      instances: [{ running: false, notRunningSince: START }],
    };
    expect(runnerProblem(reading)).toBeNull();
    expect(runnerProblem({ ...reading, now: after(3 * MINUTE + INSTANCE_DOWN_MS) })).toBe(
      'instances',
    );
  });

  it("hides the apps' problem while the machine is silent: one problem, one email", () => {
    const now = after(30 * MINUTE);
    expect(
      runnerProblem({
        ...base,
        now,
        lastSeenAt: START,
        instances: [{ running: false, notRunningSince: START }],
      }),
    ).toBe('silent');
  });

  it('says never before silent, and ignores when the API started', () => {
    const reading = { ...base, apiStartedAt: after(60 * MINUTE), now: after(30 * MINUTE) };
    expect(runnerState(reading)).toBe('never');
    expect(runnerState({ ...reading, lastSeenAt: START })).toBe('silent');
  });

  it('gives one word for the panel', () => {
    expect(runnerState({ ...base, trusted: false })).toBe('untrusted');
    expect(runnerState(base)).toBe('never');
    expect(runnerState({ ...base, lastSeenAt: START })).toBe('ok');
    expect(runnerState({ ...base, lastSeenAt: START, now: after(RUNNER_SILENT_MS) })).toBe(
      'silent',
    );
  });
});

describe('CloudRunnerWatchService', () => {
  let sent: MailMessage[];
  let runners: RunnerWithInstances[];
  let announced: Array<[string, string | null]>;
  let send: ReturnType<typeof vi.fn>;

  const runner = (patch: Partial<RunnerWithInstances> = {}): RunnerWithInstances =>
    ({
      id: 'r1',
      name: 'Owner machine',
      machine: 'OWNER',
      address: '10.0.0.2',
      tokenHash: 'a'.repeat(64),
      trustedAt: START,
      lastSeenAt: START,
      announced: null,
      lastEmailAt: null,
      createdAt: START,
      instances: [],
      ...patch,
    }) as RunnerWithInstances;

  const setup = (isTest = true) => {
    const watch = new CloudRunnerWatchService(
      {
        list: () => Promise.resolve(runners),
        setAnnounced: (id: string, value: string | null, at?: Date) => {
          announced.push([id, value]);
          const found = runners.find((item) => item.id === id);
          if (found) found.announced = value;
          if (found && at) found.lastEmailAt = at;
          return Promise.resolve();
        },
      } as unknown as CloudRunnersRepository,
      { send } as unknown as MailService,
      {
        isTest,
        leadsNotifyTo: 'team@example.com',
        siteUrl: 'https://example.com',
      } as unknown as AppConfigService,
    );
    watch.onApplicationBootstrap();
    // The API started at the same moment as in the readings.
    (watch as unknown as { startedAt: Date }).startedAt = START;
    return watch;
  };

  beforeEach(() => {
    sent = [];
    announced = [];
    runners = [runner()];
    send = vi.fn((message: MailMessage) => {
      sent.push(message);
      return Promise.resolve();
    });
  });

  it('emails a silent machine once, and again when it is over', async () => {
    const watch = setup();
    await watch.check(after(MINUTE));
    expect(sent).toHaveLength(0);
    await watch.check(after(RUNNER_SILENT_MS));
    await watch.check(after(RUNNER_SILENT_MS + MINUTE));
    expect(sent).toHaveLength(1);
    expect(sent[0]?.subject).toContain('no responde');
    expect(sent[0]?.to).toBe('team@example.com');
    expect(runners[0]?.announced).toBe('silent');
    runners[0]!.lastEmailAt = null; // the 30-minute gap has its own test
    runners[0]!.lastSeenAt = after(RUNNER_SILENT_MS + MINUTE);
    await watch.check(after(RUNNER_SILENT_MS + MINUTE));
    expect(sent).toHaveLength(2);
    expect(sent[1]?.subject).toContain('vuelve a funcionar');
    expect(runners[0]?.announced).toBeNull();
  });

  it('keeps the announced problem on the row: an API restart neither repeats nor ends it', async () => {
    const watch = setup();
    await watch.check(after(RUNNER_SILENT_MS));
    expect(sent).toHaveLength(1);
    // The API restarts and its count begins again; the machine has not called.
    const restarted = setup();
    (restarted as unknown as { startedAt: Date }).startedAt = after(RUNNER_SILENT_MS + MINUTE);
    await restarted.check(after(RUNNER_SILENT_MS + 2 * MINUTE));
    await restarted.check(after(RUNNER_SILENT_MS + 7 * MINUTE));
    expect(sent).toHaveLength(1);
    expect(runners[0]?.announced).toBe('silent');
    // Only a real call ends it.
    runners[0]!.lastEmailAt = null;
    runners[0]!.lastSeenAt = after(RUNNER_SILENT_MS + 7 * MINUTE);
    await restarted.check(after(RUNNER_SILENT_MS + 7 * MINUTE));
    expect(sent.map((message) => message.subject)).toEqual([
      '[codeqlick] La máquina de apps no responde',
      '[codeqlick] La máquina de apps vuelve a funcionar',
    ]);
  });

  it('does not raise a problem after a restart of the API for a machine that was fine', async () => {
    runners = [runner({ lastSeenAt: START })];
    const restarted = setup();
    (restarted as unknown as { startedAt: Date }).startedAt = after(30 * MINUTE);
    await restarted.check(after(31 * MINUTE));
    expect(sent).toHaveLength(0);
  });

  const crashed = (): RunnerWithInstances['instances'] =>
    [
      { id: 'i1', state: 'CRASHED', notRunningSince: START, createdAt: START },
    ] as unknown as RunnerWithInstances['instances'];
  const subjects = () => sent.map((message) => message.subject);
  const SILENT = '[codeqlick] La máquina de apps no responde';
  const OVER = '[codeqlick] La máquina de apps vuelve a funcionar';
  const NOT_RUNNING = '[codeqlick] Hay apps que no arrancan';

  it('says one thing for a silent machine whose apps are down, and not "solved" while one still is', async () => {
    runners = [runner({ lastSeenAt: START, instances: crashed() })];
    const watch = setup();
    await watch.check(after(20 * MINUTE));
    expect(subjects()).toEqual([SILENT]);
    // It calls again after 20 silent minutes, with the app still crashed: nothing is solved.
    runners[0]!.lastSeenAt = after(50 * MINUTE);
    runners[0]!.instances[0]!.notRunningSince = after(50 * MINUTE);
    await watch.check(after(51 * MINUTE));
    expect(subjects()).toEqual([SILENT]);
    expect(runners[0]?.announced).toBe('silent');
    // Five minutes later the app is still down: that is a new problem, with its own email.
    runners[0]!.lastSeenAt = after(56 * MINUTE);
    await watch.check(after(56 * MINUTE));
    expect(subjects()).toEqual([SILENT, NOT_RUNNING]);
    // The app runs: now it is solved.
    runners[0]!.instances[0]!.state = 'RUNNING';
    runners[0]!.lastSeenAt = after(90 * MINUTE);
    await watch.check(after(90 * MINUTE));
    expect(subjects()).toEqual([SILENT, NOT_RUNNING, OVER]);
  });

  it('does not say "solved" for a silent machine given a new key that has not called yet', async () => {
    runners = [runner()];
    const watch = setup();
    await watch.check(after(RUNNER_SILENT_MS));
    expect(subjects()).toEqual([SILENT]);
    // A new fingerprint: trusted from now, no call yet.
    runners[0]!.trustedAt = after(40 * MINUTE);
    runners[0]!.lastSeenAt = null;
    await watch.check(after(41 * MINUTE));
    expect(subjects()).toEqual([SILENT]);
    expect(runners[0]?.announced).toBe('silent');
    runners[0]!.lastSeenAt = after(42 * MINUTE);
    await watch.check(after(42 * MINUTE));
    expect(subjects()).toEqual([SILENT, OVER]);
  });

  it('does not say "solved" after a failed test app is stopped and another is started', async () => {
    runners = [runner({ lastSeenAt: after(10 * MINUTE), instances: crashed() })];
    const watch = setup();
    await watch.check(after(10 * MINUTE));
    expect(subjects()).toEqual([NOT_RUNNING]);
    // Stopped, and a new one added that has not reported yet.
    runners[0]!.instances = [
      { id: 'i2', state: null, notRunningSince: after(40 * MINUTE), createdAt: after(40 * MINUTE) },
    ] as unknown as RunnerWithInstances['instances'];
    runners[0]!.lastSeenAt = after(41 * MINUTE);
    await watch.check(after(41 * MINUTE));
    expect(subjects()).toEqual([NOT_RUNNING]);
    runners[0]!.instances[0]!.state = 'RUNNING' as never;
    await watch.check(after(42 * MINUTE));
    expect(subjects()).toEqual([NOT_RUNNING, OVER]);
  });

  it('sends a silence at once even inside the gap of an apps email', async () => {
    runners = [runner({ lastSeenAt: after(10 * MINUTE), instances: crashed() })];
    const watch = setup();
    await watch.check(after(10 * MINUTE));
    expect(subjects()).toEqual([NOT_RUNNING]);
    // Eleven minutes later it has stopped calling: that is worse, and isn't held for 30 minutes.
    await watch.check(after(21 * MINUTE));
    expect(subjects()).toEqual([NOT_RUNNING, SILENT]);
  });

  it('counts a machine left with no apps at all as solved', async () => {
    runners = [runner({ lastSeenAt: after(10 * MINUTE), instances: crashed() })];
    const watch = setup();
    await watch.check(after(10 * MINUTE));
    runners[0]!.instances = [];
    runners[0]!.lastSeenAt = after(41 * MINUTE);
    await watch.check(after(41 * MINUTE));
    expect(subjects()).toEqual([NOT_RUNNING, OVER]);
  });

  it('waits 30 minutes between the emails of one machine and then sends the state it is in', async () => {
    const watch = setup();
    await watch.check(after(RUNNER_SILENT_MS));
    expect(subjects()).toEqual([SILENT]);
    // It is back at once: the email that says so waits, and what was announced stays.
    runners[0]!.lastSeenAt = after(6 * MINUTE);
    await watch.check(after(6 * MINUTE));
    expect(subjects()).toEqual([SILENT]);
    expect(runners[0]?.announced).toBe('silent');
    // It fails again inside the gap: still the same announced problem, nothing sent.
    await watch.check(after(15 * MINUTE));
    expect(subjects()).toEqual([SILENT]);
    // Back for good: once the gap is over, the final state goes out.
    runners[0]!.lastSeenAt = after(36 * MINUTE);
    await watch.check(after(36 * MINUTE));
    expect(subjects()).toEqual([SILENT, OVER]);
  });

  it("warns about apps that do not run and puts none of the runner's text in the email", async () => {
    runners = [
      runner({
        lastSeenAt: after(10 * MINUTE),
        error: 'SECRET-FROM-RUNNER',
        instances: [
          {
            id: 'i1',
            state: 'FAILED',
            error: 'SECRET-FROM-RUNNER',
            output: 'SECRET-FROM-RUNNER',
            notRunningSince: START,
            createdAt: START,
          },
        ] as unknown as RunnerWithInstances['instances'],
      }),
    ];
    const watch = setup();
    await watch.check(after(10 * MINUTE));
    expect(sent).toHaveLength(1);
    expect(sent[0]?.subject).toContain('no arrancan');
    expect(JSON.stringify(sent[0])).not.toContain('SECRET-FROM-RUNNER');
    expect(JSON.stringify(sent[0])).toContain('Owner machine');
  });

  it('drops quietly what was announced of a machine that is no longer trusted', async () => {
    runners = [runner({ tokenHash: null, announced: 'silent' })];
    const watch = setup();
    await watch.check(after(60 * MINUTE));
    expect(sent).toHaveLength(0);
    expect(announced).toEqual([['r1', null]]);
  });

  it('tries again next minute when the email fails', async () => {
    send.mockRejectedValueOnce(new Error('SMTP down'));
    const watch = setup();
    await watch.check(after(RUNNER_SILENT_MS));
    expect(runners[0]?.announced).toBeNull();
    await watch.check(after(RUNNER_SILENT_MS + MINUTE));
    expect(sent).toHaveLength(1);
    expect(runners[0]?.announced).toBe('silent');
  });

  it('does not start its timer in tests', () => {
    const watch = setup(true);
    expect((watch as unknown as { timer?: unknown }).timer).toBeUndefined();
  });
});
