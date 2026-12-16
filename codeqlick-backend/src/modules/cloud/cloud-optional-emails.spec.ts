import { describe, expect, it, vi } from 'vitest';
import { fakeEmailPreferences } from '../../../test/email-preferences-fake.js';
import type { AppConfigService } from '../../config/app-config.service.js';
import type { MailService } from '../mail/mail.service.js';
import { CloudAnalyticsService } from './cloud-analytics.service.js';
import { CloudCommentsService } from './cloud-comments.service.js';
import { CloudFormsService } from './cloud-forms.service.js';
import { CloudMonitorsService } from './cloud-monitors.service.js';
import { CloudNotificationsService } from './cloud-notifications.service.js';
import { CloudUsageAlertsService } from './cloud-usage-alerts.service.js';

// Every optional Cloud email is filtered by the person's own switch (architecture 4.3 "Email
// settings", decision 152) after the team or project setting, and carries the one-click link.

const config = {
  isTest: true,
  cloudUrl: 'https://cloud.test',
  siteUrl: 'https://codeqlick.test',
  jwtAccessSecret: 'test-secret-test-secret-test-secret-test-secret',
  publicApiUrl: 'https://api.test/v1',
  accountUrl: 'https://account.codeqlick.test',
  credentialsSecret: 'credentials-secret-credentials-secret-1234',
} as unknown as AppConfigService;

const ada = { id: 'u-ada', email: 'ada@test.dev', name: 'Ada', locale: 'EN' as const };
const eva = { id: 'u-eva', email: 'eva@test.dev', name: 'Eva', locale: 'ES' as const };

type Sent = { to: string; text: string; listUnsubscribe?: string };

function mailer() {
  const send = vi.fn((_message: unknown) => Promise.resolve());
  return {
    send,
    service: { send } as unknown as MailService,
    sent: () => send.mock.calls.map((c) => c[0] as Sent),
  };
}

function expectUnsubscribe(message: Sent, locale: 'en' | 'es') {
  expect(message.listUnsubscribe).toMatch(/^https:\/\/api\.test\/v1\/email\/unsubscribe\?token=/);
  expect(message.text).toContain(`https://codeqlick.test/${locale}/email/unsubscribe?token=`);
  expect(message.text).toContain(`https://account.codeqlick.test/${locale}/notifications`);
}

// The private methods are the senders: reached the way the tick or the request reaches them.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const priv = <T>(service: unknown) => service as any as T;

describe('usage alerts (cloudUsage)', () => {
  function setup(off: string[]) {
    const mail = mailer();
    const service = new CloudUsageAlertsService(
      {
        team: vi.fn(() => Promise.resolve({ id: 't1', slug: 'acme', name: 'Acme', plan: 'FREE' })),
        claim: vi.fn(() => Promise.resolve(true)),
      } as never,
      {
        meters: vi.fn(() =>
          Promise.resolve([{ key: 'builds', used: 90, limit: 100, percent: 90 }]),
        ),
      } as never,
      { ownerEmails: vi.fn(() => Promise.resolve([ada, eva])) } as never,
      { recordSystem: vi.fn(() => Promise.resolve()) } as never,
      { available: false } as never,
      mail.service,
      config,
      fakeEmailPreferences({ cloudUsage: off }),
    );
    return { service, mail };
  }

  it('emails every owner who has it on, with the unsubscribe link', async () => {
    const { service, mail } = setup([]);
    await priv<{ checkTeam: (id: string, now: Date) => Promise<number> }>(service).checkTeam(
      't1',
      new Date(),
    );
    expect(mail.sent().map((m) => m.to)).toEqual(['ada@test.dev', 'eva@test.dev']);
    expectUnsubscribe(mail.sent()[0]!, 'en');
    expectUnsubscribe(mail.sent()[1]!, 'es');
  });

  it('skips the owner who turned it off, the others still get it', async () => {
    const { service, mail } = setup([ada.id]);
    await priv<{ checkTeam: (id: string, now: Date) => Promise<number> }>(service).checkTeam(
      't1',
      new Date(),
    );
    expect(mail.sent().map((m) => m.to)).toEqual(['eva@test.dev']);
  });

  it('sends nothing when every owner turned it off', async () => {
    const { service, mail } = setup([ada.id, eva.id]);
    await priv<{ checkTeam: (id: string, now: Date) => Promise<number> }>(service).checkTeam(
      't1',
      new Date(),
    );
    expect(mail.send).not.toHaveBeenCalled();
  });
});

describe('analytics limit (cloudUsage)', () => {
  it('skips the owner who turned usage emails off', async () => {
    const mail = mailer();
    const service = new CloudAnalyticsService(
      {
        claimOverLimit: vi.fn(() => Promise.resolve(true)),
        team: vi.fn(() => Promise.resolve({ name: 'Acme', slug: 'acme' })),
      } as never,
      {} as never,
      {} as never,
      { ownerEmails: vi.fn(() => Promise.resolve([ada, eva])) } as never,
      mail.service,
      config,
      fakeEmailPreferences({ cloudUsage: [ada.id] }),
    );
    await priv<{ warnLimit: (t: string, l: number, m: string) => Promise<void> }>(
      service,
    ).warnLimit('t1', 100, '2026-12');
    expect(mail.sent().map((m) => m.to)).toEqual(['eva@test.dev']);
    expectUnsubscribe(mail.sent()[0]!, 'es');
  });
});

describe('forms (cloudForms and cloudUsage)', () => {
  const form = {
    id: 'f1',
    name: 'Contact',
    recipientIds: [ada.id, eva.id],
    project: { teamId: 't1', name: 'Acme', slug: 'acme', team: { slug: 'team-a', name: 'Team A' } },
  };

  function setup(off: { cloudForms?: string[]; cloudUsage?: string[] }) {
    const mail = mailer();
    const service = new CloudFormsService(
      {
        recipients: vi.fn(() => Promise.resolve([ada, eva])),
        claimOverLimit: vi.fn(() => Promise.resolve(true)),
      } as never,
      { ownerEmails: vi.fn(() => Promise.resolve([ada, eva])) } as never,
      {} as never,
      {} as never,
      {} as never,
      mail.service,
      config,
      fakeEmailPreferences(off),
    );
    return { service, mail };
  }

  it('keeps the form recipients the project chose, minus those who turned it off', async () => {
    const { service, mail } = setup({ cloudForms: [eva.id] });
    await priv<{
      notify: (f: unknown, v: unknown, page: string | null) => Promise<void>;
    }>(service).notify(form, { fields: { Name: 'Lin' }, email: null, subject: null }, null);
    expect(mail.sent().map((m) => m.to)).toEqual(['ada@test.dev']);
    expectUnsubscribe(mail.sent()[0]!, 'en');
  });

  it('"forms limit reached" follows the usage switch, not the form one', async () => {
    const { service, mail } = setup({ cloudForms: [ada.id, eva.id], cloudUsage: [ada.id] });
    await priv<{ warnLimit: (f: unknown, l: number, m: string) => Promise<void> }>(
      service,
    ).warnLimit(form, 50, '2026-12');
    expect(mail.sent().map((m) => m.to)).toEqual(['eva@test.dev']);
    expectUnsubscribe(mail.sent()[0]!, 'es');
  });
});

describe('preview mentions (cloudMentions)', () => {
  it('emails only the mentioned people who have it on', async () => {
    const mail = mailer();
    const service = new CloudCommentsService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      mail.service,
      config,
      fakeEmailPreferences({ cloudMentions: [ada.id] }),
    );
    await priv<{ tell: (...args: unknown[]) => Promise<void> }>(service).tell(
      { user: { name: 'Lin', email: 'lin@test.dev' } },
      { name: 'Acme', slug: 'acme', team: { slug: 'team-a' } },
      'abc123',
      '/',
      'Look',
      [ada, eva],
    );
    expect(mail.sent().map((m) => m.to)).toEqual(['eva@test.dev']);
    expectUnsubscribe(mail.sent()[0]!, 'es');
  });
});

describe('monitor alerts (cloudMonitors)', () => {
  it('keeps the members an admin chose, minus those who turned it off', async () => {
    const mail = mailer();
    const service = new CloudMonitorsService(
      { alertees: vi.fn(() => Promise.resolve([ada, eva])) } as never,
      {} as never,
      {} as never,
      mail.service,
      config,
      { monitorAlert: vi.fn() } as never,
      fakeEmailPreferences({ cloudMonitors: [eva.id] }),
    );
    await priv<{ alert: (...args: unknown[]) => Promise<void> }>(service).alert(
      {
        id: 'm1',
        name: 'API',
        url: 'https://a.test',
        teamId: 't1',
        alertIds: [ada.id, eva.id],
        projectId: null,
        team: { name: 'Team A', slug: 'team-a' },
      },
      'down',
      'timeout',
      {},
    );
    expect(mail.sent().map((m) => m.to)).toEqual(['ada@test.dev']);
    expectUnsubscribe(mail.sent()[0]!, 'en');
  });
});

describe('build emails of EMAIL channels (cloudBuilds)', () => {
  const event = {
    event: 'test',
    project: { slug: 'acme', name: 'Acme' },
    build: {
      number: 1,
      branch: 'main',
      commit: 'abcdef123',
      commitMessage: null,
      error: null,
      keptAsPreview: false,
      url: 'https://cloud.test/en/console/t/acme',
    },
    deployment: null,
    sentAt: new Date().toISOString(),
  };
  const channel = { id: 'c1', kind: 'EMAIL', locale: 'en', recipientIds: [ada.id, eva.id] };

  function setup(off: string[]) {
    const mail = mailer();
    const service = new CloudNotificationsService(
      { recipients: vi.fn(() => Promise.resolve([ada, eva])) } as never,
      {} as never,
      {} as never,
      mail.service,
      config,
      fakeEmailPreferences({ cloudBuilds: off }),
    );
    const deliver = priv<{ deliver: (...args: unknown[]) => Promise<unknown> }>(service).deliver(
      channel,
      event,
      't1',
    );
    return { deliver, mail };
  }

  it('skips the recipient who turned it off', async () => {
    const { deliver, mail } = setup([ada.id]);
    await expect(deliver).resolves.toEqual({ error: null, rateLimited: false });
    expect(mail.sent().map((m) => m.to)).toEqual(['eva@test.dev']);
    expectUnsubscribe(mail.sent()[0]!, 'es');
  });

  it('is not a failure of the channel when everyone turned it off', async () => {
    const { deliver, mail } = setup([ada.id, eva.id]);
    await expect(deliver).resolves.toEqual({ error: null, rateLimited: false, allOptedOut: true });
    expect(mail.send).not.toHaveBeenCalled();
  });

  it('"Send a test" tells the sender nobody got it, without marking the channel failed', async () => {
    const repository = {
      recipients: vi.fn(() => Promise.resolve([ada, eva])),
      find: vi.fn(() => Promise.resolve(channel)),
      failed: vi.fn(),
      succeeded: vi.fn(),
    };
    const service = new CloudNotificationsService(
      repository as never,
      {
        project: vi.fn(() =>
          Promise.resolve({
            project: { id: 'p1', slug: 'acme', name: 'Acme', teamId: 't1' },
            membership: { team: { slug: 't' } },
          }),
        ),
      } as never,
      {} as never,
      mailer().service,
      config,
      fakeEmailPreferences({ cloudBuilds: [ada.id, eva.id] }),
    );
    await expect(service.test({} as never, 'p1', 'c1')).resolves.toEqual({
      ok: false,
      error: 'Everyone on this channel turned build emails off in their own settings',
    });
    expect(repository.failed).not.toHaveBeenCalled();
    expect(repository.succeeded).not.toHaveBeenCalled();
  });
});
