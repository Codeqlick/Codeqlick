/**
 * Text written by others shown in the console (architecture 6.3.1, Security, point 3): markup in
 * a build log, a commit message, a form submission, a team's or a project's name is shown as
 * text and runs nothing. The console shares an origin with the admin panel on codeqlick.com, so
 * each kind has its own test (deployment comments: `CommentThread.test.tsx`).
 */
import { cloneElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  me: vi.fn(),
  projects: vi.fn(),
  build: vi.fn(),
  deployment: vi.fn(),
  forms: vi.fn(),
  members: vi.fn(),
  submissions: vi.fn(),
  team: vi.fn(),
  monitors: vi.fn(),
  events: vi.fn(),
}));

const PAYLOAD = '<img src=x onerror=alert(1)><script>alert(2)</script>';
const ESCAPED_SCRIPT = '&lt;script&gt;alert(2)&lt;/script&gt;';

vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
  useRouter: () => ({ refresh: () => undefined }),
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string) => key,
  setRequestLocale: () => undefined,
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('@/lib/env', () => ({ env: {} }));
vi.mock('@/lib/api/cloud', () => ({
  getCloudMe: api.me,
  listCloudProjects: api.projects,
  getCloudBuild: api.build,
  getCloudDeployment: api.deployment,
  listCloudForms: api.forms,
  listCloudMembers: api.members,
  listCloudSubmissions: api.submissions,
  getCloudTeam: api.team,
  listCloudMonitors: api.monitors,
  listCloudEvents: api.events,
}));
vi.mock('@/lib/webapp-request', () => ({ appPath: async (path: string) => path }));
vi.mock('@/components/app/ActionForm', () => ({
  ActionForm: ({ children }: { children: ReactNode }) => <form>{children}</form>,
  FormInput: ({ label }: { label: string }) => <label>{label}</label>,
  FormCheckbox: ({ label }: { label: string }) => <label>{label}</label>,
  FormCheckboxGroup: () => null,
  FormSelect: ({ label }: { label: string }) => <label>{label}</label>,
  FormTextarea: ({ label }: { label: string }) => <label>{label}</label>,
}));
vi.mock('@/components/ui/Pagination', () => ({ Pagination: () => null }));
vi.mock('@/components/app/AutoRefresh', () => ({ AutoRefresh: () => null }));
vi.mock('@/components/app/CopyLink', () => ({ CopyLink: () => null }));
vi.mock('@/components/cloud/EmailOffNote', () => ({ EmailOffNote: () => null }));
// The console's Server Actions call the API: any of them is a no-op here.
vi.mock('@/app/[locale]/cloud/actions', () => {
  const noop = () => undefined;
  return {
    createTeamAction: noop,
    cancelBuildAction: noop,
    startBuildAction: noop,
    createFormAction: noop,
    setRoleAction: noop,
    setTeamTwoFactorAction: noop,
    inviteAction: noop,
    revokeInviteAction: noop,
    removeMemberAction: noop,
    createMonitorAction: noop,
    addNoticeUpdateAction: noop,
    createNoticeAction: noop,
    deleteNoticeAction: noop,
    editNoticeAction: noop,
    deleteFormAction: noop,
    deleteSubmissionAction: noop,
    markSubmissionSpamAction: noop,
    replaceFormKeyAction: noop,
    toggleFormAction: noop,
    toggleSpamFilterAction: noop,
  };
});

/** Resolves the async components of a tree (React's static renderer can't wait for them). */
async function settle(node: ReactNode): Promise<ReactNode> {
  if (Array.isArray(node)) return Promise.all(node.map(settle));
  if (!isValidElement(node)) return node;
  const element = node as ReactElement<{ children?: ReactNode }>;
  if (typeof element.type === 'function' && element.type.constructor.name === 'AsyncFunction') {
    const resolved = await (element.type as (props: unknown) => Promise<ReactNode>)(element.props);
    return settle(resolved);
  }
  const { children } = element.props;
  return children === undefined
    ? element
    : cloneElement(element, { children: await settle(children) });
}

/** Markup in the text is shown, never made: the escaped form is there and the live tags aren't. */
function expectOnlyText(markup: string) {
  // React's own script that replays a form sent before hydration is the only one allowed.
  const html = markup.replace(/<script>addEventListener\("submit".*?<\/script>/s, '');
  expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  expect(html).toContain(ESCAPED_SCRIPT);
  expect(html).not.toContain('<script');
  expect(html).not.toContain('<img');
}

describe('the console shows text written by others as text (architecture 6.3.1)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('team names', async () => {
    api.me.mockResolvedValue({
      termsVersion: '1',
      teams: [{ id: 't1', slug: 'acme', name: PAYLOAD, role: 'OWNER', twoFactorBlocked: false }],
    });
    const { default: ConsolePage } = await import('./(console)/console/page');
    const html = renderToStaticMarkup(
      await ConsolePage({ params: Promise.resolve({ locale: 'en' }) }),
    );
    expectOnlyText(html);
  });

  it('project names, commit messages, branches and build logs', async () => {
    api.projects.mockResolvedValue({ items: [{ id: 'p1', slug: 'site', name: PAYLOAD }] });
    api.build.mockResolvedValue({
      id: 'b1',
      number: 3,
      trigger: 'push',
      hookName: null,
      target: 'preview',
      branch: PAYLOAD,
      commit: 'abcdef0123456789',
      commitMessage: PAYLOAD,
      author: null,
      pullRequest: null,
      noCache: false,
      status: 'FAILED',
      error: PAYLOAD,
      deploymentId: null,
      keptAsPreview: false,
      queuedAt: '2026-12-28T10:00:00.000Z',
      startedAt: null,
      finishedAt: null,
      durationMs: null,
      audit: null,
      log: `npm ERR! ${PAYLOAD}`,
    });
    const { default: BuildPage } =
      await import('./(console)/console/[team]/[project]/builds/[number]/page');
    const html = renderToStaticMarkup(
      await BuildPage({
        params: Promise.resolve({ locale: 'en', team: 'acme', project: 'site', number: '3' }),
      }),
    );
    expectOnlyText(html);
    // The name of the project, the commit's message and the log each hold the payload.
    expect(html.split(ESCAPED_SCRIPT).length - 1).toBeGreaterThanOrEqual(4);
  });

  it('form submissions and form names', async () => {
    api.forms.mockResolvedValue({
      items: [
        {
          id: 'f1',
          name: PAYLOAD,
          key: 'k',
          endpoint: 'https://api.example/forms/k',
          enabled: true,
          notify: false,
          recipientIds: [],
          spamFilter: true,
          submissions: 1,
          spam: 0,
          createdAt: '2026-12-28T10:00:00.000Z',
        },
      ],
    });
    api.submissions.mockResolvedValue({
      items: [
        {
          id: 's1',
          data: { [PAYLOAD]: PAYLOAD, email: PAYLOAD },
          email: PAYLOAD,
          page: PAYLOAD,
          spam: false,
          spamReason: null,
          createdAt: '2026-12-28T10:00:00.000Z',
        },
      ],
      page: 1,
      totalPages: 1,
    });
    const { FormsTab } = await import('./(console)/console/[team]/[project]/FormsTab');
    const tab = (await FormsTab({
      locale: 'en',
      teamSlug: 'acme',
      projectId: 'p1',
      projectSlug: 'site',
      path: '/acme/site',
      base: '/cloud/console/acme/site',
      admin: false,
      formId: 'f1',
      view: 'inbox',
      page: 1,
    })) as ReactElement<Record<string, unknown>> & {
      type: (props: Record<string, unknown>) => Promise<ReactNode>;
    };
    // The open form's submissions are an async component of their own.
    const html = renderToStaticMarkup(await tab.type(tab.props));
    expectOnlyText(html);
    // The field names, the values and the page of the submission, and the form's name.
    expect(html.split(ESCAPED_SCRIPT).length - 1).toBeGreaterThanOrEqual(4);
  });

  it('analytics: pages, referrers and events sent by anonymous visitors', async () => {
    const rows = [{ key: PAYLOAD, visitors: 1, count: 2 }];
    const { AnalyticsReport } =
      await import('./(console)/console/[team]/[project]/AnalyticsReport');
    const html = renderToStaticMarkup(
      await AnalyticsReport({
        locale: 'en',
        period: '7d',
        periodHref: () => '/x',
        report: {
          totals: { visitors: 1, pageviews: 2 },
          previous: { visitors: 0, pageviews: 0, complete: true },
          series: [{ t: '2026-12-28', visitors: 1, pageviews: 2 }],
          pages: rows,
          referrers: rows,
          browsers: rows,
          os: rows,
          devices: rows,
          events: rows,
        } as never,
      }),
    );
    expectOnlyText(html);
    // Pages, referrers, browsers, systems, devices and events: six tables, six payloads.
    expect(html.split(ESCAPED_SCRIPT).length - 1).toBeGreaterThanOrEqual(6);
  });

  it('member names and emails', async () => {
    api.team.mockResolvedValue({ slug: 'acme', name: 'Acme', role: 'OWNER' });
    api.me.mockResolvedValue({ user: { id: 'u1' }, teams: [] });
    api.members.mockResolvedValue({
      items: [
        {
          userId: 'u2',
          name: PAYLOAD,
          email: PAYLOAD,
          role: 'MEMBER',
          joinedAt: '2026-12-28T10:00:00.000Z',
          twoFactor: false,
        },
      ],
      invites: [{ id: 'i1', email: PAYLOAD, role: 'MEMBER', expiresAt: '2026-12-30T10:00:00Z' }],
    });
    const { default: MembersPage } = await import('./(console)/console/[team]/members/page');
    const html = renderToStaticMarkup(
      await MembersPage({ params: Promise.resolve({ locale: 'en', team: 'acme' }) }),
    );
    expectOnlyText(html);
  });

  it('monitor names, addresses and errors', async () => {
    api.team.mockResolvedValue({ slug: 'acme', name: 'Acme', role: 'MEMBER' });
    api.members.mockResolvedValue({ items: [], invites: [] });
    api.monitors.mockResolvedValue({
      items: [
        {
          id: 'm1',
          name: PAYLOAD,
          kind: 'HTTP',
          url: `https://example.com/${PAYLOAD}`,
          status: 'DOWN',
          statusSince: '2026-12-28T10:00:00.000Z',
          slowSince: null,
          lastError: PAYLOAD,
        },
      ],
    });
    const { default: MonitorsPage } = await import('./(console)/console/[team]/monitors/page');
    const html = renderToStaticMarkup(
      await MonitorsPage({ params: Promise.resolve({ locale: 'en', team: 'acme' }) }),
    );
    expectOnlyText(html);
  });

  it('status notices: titles and updates', async () => {
    const notice = {
      id: 'n1',
      kind: 'INCIDENT',
      title: PAYLOAD,
      state: 'INVESTIGATING',
      open: true,
      monitorIds: ['m1'],
      startsAt: null,
      endsAt: null,
      resolvedAt: null,
      createdBy: PAYLOAD,
      createdAt: '2026-12-28T10:00:00.000Z',
      updatedAt: '2026-12-28T10:00:00.000Z',
      updates: [
        {
          id: 'u1',
          state: 'INVESTIGATING',
          body: PAYLOAD,
          createdBy: PAYLOAD,
          createdAt: '2026-12-28T10:00:00.000Z',
        },
      ],
    };
    const { NoticesSection } =
      await import('./(console)/console/[team]/status-page/NoticesSection');
    const html = renderToStaticMarkup(
      await settle(
        await NoticesSection({
          locale: 'en',
          team: 'acme',
          admin: true,
          monitors: [{ id: 'm1', name: PAYLOAD }] as never,
          open: [notice] as never,
          past: {
            items: [{ ...notice, open: false, state: 'RESOLVED' }],
            page: 1,
            totalPages: 1,
          } as never,
        }),
      ),
    );
    expectOnlyText(html);
    expect(html.split(ESCAPED_SCRIPT).length - 1).toBeGreaterThanOrEqual(4);
  });

  it('the event log: targets, actors, tokens and addresses', async () => {
    api.team.mockResolvedValue({ slug: 'acme', name: 'Acme', role: 'MEMBER' });
    api.events.mockResolvedValue({
      items: [
        {
          id: 'e1',
          action: 'project.create',
          actor: { id: 'u1', name: PAYLOAD },
          token: PAYLOAD,
          targetLabel: PAYLOAD,
          details: null,
          ip: PAYLOAD,
          createdAt: '2026-12-28T10:00:00.000Z',
        },
      ],
      page: 1,
      totalPages: 1,
    });
    const { default: EventsPage } = await import('./(console)/console/[team]/events/page');
    const html = renderToStaticMarkup(
      await EventsPage({
        params: Promise.resolve({ locale: 'en', team: 'acme' }),
        searchParams: Promise.resolve({}),
      }),
    );
    expectOnlyText(html);
  });
});
