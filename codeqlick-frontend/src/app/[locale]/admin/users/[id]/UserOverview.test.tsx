/**
 * A user's page in the admin panel (architecture 4.21): the overview from the detail route, and
 * the page's two tabs. Nothing from the API is HTML and only http(s) addresses are links.
 */
import { cloneElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { Suspense } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTranslator } from 'use-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import en from '@/messages/en.json';
import es from '@/messages/es.json';
import type { AdminUser, AdminUserDetail } from '@/lib/api/types';

const api = vi.hoisted(() => ({
  user: vi.fn(),
  detail: vi.fn(),
  list: vi.fn(),
}));
const catalogues = { en, es } as const;

vi.mock('next-intl/server', () => ({
  getTranslations: async ({ locale, namespace }: { locale: 'en' | 'es'; namespace?: string }) =>
    createTranslator({
      locale,
      messages: catalogues[locale] as never,
      namespace: namespace as never,
    }),
}));
vi.mock('@/i18n/navigation', () => ({
  Link: ({
    href,
    children,
    ...rest
  }: {
    href: string | { pathname: string; query?: object };
    children: ReactNode;
    'aria-current'?: 'page';
    'aria-label'?: string;
  }) => (
    <a
      href={
        typeof href === 'string'
          ? href
          : `${href.pathname}?${new URLSearchParams(href.query as Record<string, string>)}`
      }
      aria-current={rest['aria-current']}
      aria-label={rest['aria-label']}
    >
      {children}
    </a>
  ),
}));
vi.mock('@/lib/env', () => ({ env: {} }));
vi.mock('@/lib/api/users', () => ({
  adminGetUser: api.user,
  adminGetUserDetail: api.detail,
  adminListUsers: api.list,
}));
vi.mock('@/lib/auth/session', () => ({ getCurrentUser: async () => ({ id: 'admin-1' }) }));
vi.mock('@/components/app/ActionForm', () => ({
  ActionForm: ({ children }: { children: ReactNode }) => <form>{children}</form>,
  FormInput: ({ name }: { name: string }) => <input name={name} />,
  FormSelect: ({ name }: { name: string }) => <select name={name} aria-label={name} />,
  FormCheckbox: ({ name }: { name: string }) => <input type="checkbox" name={name} />,
}));
vi.mock('@/components/app/AccountKindBadge', () => ({
  AccountKindBadge: () => <span>Client</span>,
}));
vi.mock('@/components/app/DeleteForm', () => ({ DeleteForm: () => <form data-delete /> }));
vi.mock('@/components/ui/SubmitButton', () => ({
  SubmitButton: ({ children }: { children: ReactNode }) => <button>{children}</button>,
}));
vi.mock('../actions', () => {
  const action = async () => ({ status: 'idle' });
  return {
    addCompanyPersonAction: action,
    deleteUserAction: action,
    resetPasswordAction: action,
    sendInvitationAction: action,
    sendWeeklyDigestAction: action,
    updateUserAction: action,
  };
});

import EditUserPage from './page';
import { OverviewSkeleton } from './OverviewSkeleton';
import { UserOverview } from './UserOverview';

/** Runs the components of a tree, async ones included (React's static renderer can't wait for them). */
async function settle(node: ReactNode): Promise<ReactNode> {
  if (Array.isArray(node)) return Promise.all(node.map(settle));
  if (!isValidElement(node)) return node;
  const element = node as ReactElement<{ children?: ReactNode }>;
  if (typeof element.type === 'function') {
    const resolved = await (element.type as (props: unknown) => Promise<ReactNode>)(element.props);
    return settle(resolved);
  }
  const { children } = element.props;
  return children === undefined
    ? element
    : cloneElement(element, { children: await settle(children) });
}

const emptyList = { total: 0, items: [] };

function detail(over: Partial<AdminUserDetail> = {}): AdminUserDetail {
  return {
    account: {
      createdAt: '2026-01-05T10:00:00.000Z',
      registeredAt: '2026-01-05T10:00:00.000Z',
      signupApp: null,
      apps: [],
      twoFactor: false,
      passkeys: 0,
      sessions: 0,
      lastActiveAt: null,
      memberOf: null,
    },
    teams: emptyList,
    projects: emptyList,
    proposals: emptyList,
    tickets: emptyList,
    menuPlan: null,
    menus: emptyList,
    meetingRooms: emptyList,
    bookingPages: emptyList,
    activity: [],
    ...over,
  };
}

function user(over: Partial<AdminUser> = {}): AdminUser {
  return {
    id: 'u1',
    name: 'Ana Prueba',
    username: 'ana',
    email: 'ana@example.com',
    role: 'CLIENT',
    isActive: true,
    memberOfId: null,
    locale: 'es',
    weeklyDigest: true,
    monthlyReport: true,
    registered: true,
    kind: 'client',
    apps: [],
    signupApp: null,
    createdAt: '2026-01-05T10:00:00.000Z',
    owns: { projects: 0, members: 0, proposals: 0, tickets: 0 },
    ...over,
  } as AdminUser;
}

function full(): AdminUserDetail {
  const projects = Array.from({ length: 20 }, (_, i) => ({
    id: `tp${i}`,
    slug: `site-${i}`,
    name: `Site ${i}`,
    url: `https://site-${i}.example.com`,
    suspendedAt: i === 0 ? '2026-12-01T10:00:00.000Z' : null,
    lastDeployedAt: i === 1 ? null : '2026-12-20T10:00:00.000Z',
  }));
  return detail({
    account: {
      createdAt: '2026-01-05T10:00:00.000Z',
      registeredAt: '2026-01-06T10:00:00.000Z',
      signupApp: 'citas',
      apps: ['citas', 'menu'],
      twoFactor: true,
      passkeys: 2,
      sessions: 3,
      lastActiveAt: '2026-12-30T09:30:00.000Z',
      memberOf: null,
    },
    teams: {
      total: 1,
      items: [
        {
          id: 't1',
          slug: 'acme',
          name: 'Acme team',
          role: 'OWNER',
          plan: 'PRO',
          subscription: {
            status: 'active',
            currentPeriodEnd: '2027-01-15T00:00:00.000Z',
            cancelAtPeriodEnd: false,
            amountCents: 900,
          },
          members: 3,
          storageBytes: 5 * 1024 * 1024,
          projects: { total: 37, items: projects },
        },
      ],
    },
    projects: {
      total: 1,
      items: [
        {
          id: 'p1',
          name: 'Web de Ana',
          phase: 'LAUNCHED',
          progress: 100,
          siteUrl: 'https://ana.example.com',
          maintenance: 'ACTIVE',
          createdAt: '2026-02-01T10:00:00.000Z',
        },
      ],
    },
    proposals: {
      total: 45,
      items: [
        {
          id: 'pr1',
          number: 7,
          title: 'Tienda online',
          status: 'ACCEPTED',
          expired: false,
          total: 120000,
          currency: 'EUR',
          createdAt: '2026-03-01T10:00:00.000Z',
        },
      ],
    },
    tickets: {
      total: 1,
      items: [
        {
          id: 'k1',
          number: 3,
          title: 'No carga',
          status: 'OPEN',
          createdAt: '2026-04-01T10:00:00.000Z',
        },
      ],
    },
    menuPlan: {
      status: 'active',
      currentPeriodEnd: '2027-02-01T00:00:00.000Z',
      cancelAtPeriodEnd: true,
      amountCents: 500,
    },
    menus: {
      total: 1,
      items: [
        {
          id: 'm1',
          slug: 'bar-ana',
          businessName: 'Bar Ana',
          url: 'https://menu.example.com/bar-ana',
          enabled: true,
          suspendedAt: null,
          createdAt: '2026-05-01T10:00:00.000Z',
        },
      ],
    },
    meetingRooms: {
      total: 2,
      items: [
        { id: 'r1', title: 'Sala diaria', lastUsedAt: null, createdAt: '2026-05-01T10:00:00.000Z' },
      ],
    },
    bookingPages: {
      total: 1,
      items: [
        {
          id: 'b1',
          title: 'Citas de Ana',
          slug: 'ana',
          url: 'https://citas.example.com/ana',
          enabled: false,
          createdAt: '2026-05-01T10:00:00.000Z',
        },
      ],
    },
    activity: [
      {
        id: 'a0',
        action: 'account.sessions_revoked',
        actorName: 'Ana Prueba',
        targetType: 'account',
        targetLabel: null,
        createdAt: '2026-12-30T08:00:00.000Z',
      },
      {
        id: 'a1',
        action: 'user.updated',
        actorName: 'Admin',
        targetType: 'user',
        targetLabel: 'Ana Prueba',
        createdAt: '2026-12-29T10:00:00.000Z',
      },
    ],
  });
}

async function overview(
  d: AdminUserDetail | null,
  options: { locale?: 'en' | 'es'; user?: AdminUser } = {},
) {
  return renderToStaticMarkup(
    await settle(
      await UserOverview({
        detail: d,
        user: options.user ?? user(),
        locale: options.locale ?? 'en',
      }),
    ),
  );
}

async function page(tab?: string, locale: 'en' | 'es' = 'en') {
  const element = await EditUserPage({
    params: Promise.resolve({ locale, id: 'u1' }),
    searchParams: Promise.resolve(tab ? { tab } : {}),
  });
  return renderToStaticMarkup(await settle(element));
}

beforeEach(() => {
  api.user.mockReset().mockResolvedValue(user());
  api.detail.mockReset().mockResolvedValue(detail());
  api.list.mockReset().mockResolvedValue({ items: [] });
});

describe("a user's overview", () => {
  it('shows everything a full person has, in order, and says how many more there are', async () => {
    const out = await overview(full());
    const order = [
      'Account',
      'Teams',
      'Client work',
      'Menus, meetings and booking pages',
      'Activity',
    ].map((title) => out.indexOf(`>${title}</h2>`));
    expect(order.every((index) => index > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(out).toContain('Acme team');
    expect(out).toContain('PRO plan');
    expect(out).toContain('Subscription: active · renews on');
    expect(out).toContain('a month');
    expect(out).toContain('3 members');
    expect(out).toContain('Showing the latest 20 of 37.');
    expect(out).toContain('Showing the latest 1 of 45.');
    expect(out).toContain('Showing the latest 1 of 2.');
    expect(out).toContain('href="/admin/cloud?q=Site+0"');
    expect(out).toContain('href="https://site-0.example.com/"');
    expect(out).toContain('Suspended');
    expect(out).toContain('href="/admin/projects/p1"');
    expect(out).toContain('href="/admin/proposals/pr1"');
    expect(out).toContain('href="/admin/support/k1"');
    expect(out).toContain('Menu plan: active · ends on');
    expect(out).toContain('Never used');
    expect(out).toContain('Closed');
    expect(out).toContain('Citas, Menu');
    expect(out).toContain('rel="noopener noreferrer"');
    // Apps and machines are not on the page.
    expect(out).not.toMatch(/machine/i);
  });

  it('tells suspended, online and not published projects apart, and names the link', async () => {
    const out = await overview(full());
    const rows = out.split('<tr>').filter((row) => row.includes('Site '));
    const row = (name: string) =>
      rows.find((candidate) => candidate.includes(`>${name}</a>`)) ?? '';
    expect(row('Site 0')).toContain('Suspended');
    expect(row('Site 1')).toContain('Not published');
    expect(row('Site 1')).not.toContain('Online');
    expect(row('Site 2')).toContain('Online');
    expect(out).toContain('aria-label="Find Site 0 in Admin → Console"');
    expect(out).toContain('aria-label="Find Bar Ana in Admin → Menus"');
    expect(out).not.toContain('>Find in Admin');
  });

  it('shows the first 5 rows of a list and the rest in a native disclosure', async () => {
    const out = await overview(full());
    expect(out).toContain('<summary>Show 15 more</summary>');
    const [shown, rest = ''] = out.split('<summary>Show 15 more</summary>');
    expect(shown).toContain('Site 4');
    expect(shown).not.toContain('Site 5<');
    expect(rest).toContain('Site 5');
    expect(rest).toContain('Site 19');
    expect(out).toContain('Showing the latest 20 of 37.');
    const few = full();
    few.teams.items[0]!.projects = {
      total: 5,
      items: few.teams.items[0]!.projects.items.slice(0, 5),
    };
    expect(await overview(few)).not.toContain('<summary>');
  });

  it('never says "all their other devices" when the activity has no details', async () => {
    const out = await overview(full());
    expect(out).toContain('signed out other devices');
    expect(out).not.toContain('all their other devices');
    expect(
      (await overview(full(), { locale: 'es' })).includes('cerró la sesión en otros dispositivos'),
    ).toBe(true);
  });

  it('gives a cancelled subscription neither a renewal date nor an amount', async () => {
    const d = full();
    const cancelled = {
      status: 'canceled',
      currentPeriodEnd: '2027-01-15T00:00:00.000Z',
      cancelAtPeriodEnd: false,
      amountCents: 900,
    };
    d.teams.items[0]!.subscription = cancelled;
    d.menuPlan = { ...cancelled, status: 'unpaid' };
    const out = await overview(d);
    expect(out).toContain('Subscription: cancelled<');
    expect(out).toContain('Menu plan: unpaid<');
    expect(out).not.toContain('renews on');
    expect(out).not.toContain('a month');
    for (const status of ['active', 'trialing', 'past_due']) {
      d.teams.items[0]!.subscription = { ...cancelled, status };
      expect(await overview(d)).toContain('renews on 15 Jan 2027 · €9.00 a month');
    }
  });

  it("shows an expired proposal with the panel's expired badge", async () => {
    const d = full();
    d.proposals.items[0] = { ...d.proposals.items[0]!, status: 'SENT', expired: true };
    const out = await overview(d);
    expect(out).toMatch(/_warning_[a-z0-9]+">Expired</);
    expect(out).not.toContain('>Sent<');
    expect(await overview(full())).toContain('>Accepted<');
  });

  it('leaves out empty sections, except the account and the teams, which say so', async () => {
    const out = await overview(detail());
    expect(out).toContain('>Account</h2>');
    expect(out).toContain('>Teams</h2>');
    expect(out).toContain('They aren&#x27;t a member of any team.');
    expect(out).not.toContain('Client work');
    expect(out).not.toContain('Menus, meetings');
    expect(out).not.toContain('>Activity</h2>');
    expect(out).toContain('None');
  });

  it('reads well for an administrator and for an unregistered client', async () => {
    const admin = await overview(detail(), { user: user({ role: 'ADMIN', kind: null }) });
    expect(admin).toContain('Admin');
    const unregistered = await overview(
      detail({
        account: { ...detail().account, registeredAt: null },
      }),
      { user: user({ registered: false }) },
    );
    expect(unregistered).toContain('Invited, not registered yet');
  });

  it('links a person of a company to the company account', async () => {
    const out = await overview(
      detail({ account: { ...detail().account, memberOf: { id: 'c1', name: 'Acme SL' } } }),
    );
    expect(out).toContain('<a href="/admin/users/c1">Acme SL</a>');
  });

  it('says so when the detail could not be read', async () => {
    const out = await overview(null);
    expect(out).toContain('The overview couldn&#x27;t be loaded');
    expect(out).toContain('role="alert"');
  });

  it('only turns http(s) addresses into links and never renders HTML from the API', async () => {
    const d = full();
    d.projects.items[0]!.siteUrl = 'javascript:alert(1)';
    d.projects.items[0]!.name = '<img src=x onerror=alert(1)>';
    d.menus.items[0]!.url = 'data:text/html,<script>alert(1)</script>';
    const out = await overview(d);
    expect(out).not.toContain('href="javascript:');
    expect(out).not.toContain('href="data:');
    expect(out).toContain('javascript:alert(1)');
    expect(out).not.toContain('<img');
    expect(out).not.toContain('<script');
    expect(out).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  it('is in Spanish with its plurals, dates and money', async () => {
    const out = await overview(full(), { locale: 'es' });
    expect(out).toContain('>Cuenta</h2>');
    expect(out).toContain('>Equipos</h2>');
    expect(out).toContain('3 miembros');
    expect(out).toContain('Se muestran los últimos 20 de 37.');
    expect(out).toContain('1200,00');
    expect(out).toContain('Suscripción activa · se renueva el');
    expect(out).toContain('Plan de Menu activo · termina el');
  });
});

describe("a user's page", () => {
  it('opens on the overview, with two tabs and the badges in the header', async () => {
    api.detail.mockResolvedValue(full());
    const out = await page();
    expect(out).toContain('aria-current="page">Overview</a>');
    expect(out).toContain('href="/admin/users/u1?tab=settings"');
    expect(out).toContain('>Acme team</h3>');
    expect(out).toContain('Client');
    expect(out).not.toContain('name="weeklyDigest"');
  });

  it('keeps everything the page had under Settings, without asking for the detail', async () => {
    const out = await page('settings');
    expect(out).toContain('aria-current="page">Settings</a>');
    expect(out).toContain('name="weeklyDigest"');
    expect(out).toContain('Reset password');
    expect(out).toContain('id="people"');
    expect(api.detail).not.toHaveBeenCalled();
  });

  it('keeps Settings working when the detail fails, and tells it on the overview', async () => {
    api.detail.mockRejectedValue(new Error('down'));
    expect(await page()).toContain('The overview couldn&#x27;t be loaded');
    expect(await page('settings')).toContain('name="weeklyDigest"');
  });

  it('shows the header and the tabs at once: the detail loads inside a Suspense boundary', async () => {
    const element = await EditUserPage({
      params: Promise.resolve({ locale: 'en', id: 'u1' }),
      searchParams: Promise.resolve({}),
    });
    expect(api.detail).not.toHaveBeenCalled();
    const found: ReactElement<{ fallback?: ReactElement }>[] = [];
    const walk = (node: ReactNode): void => {
      if (Array.isArray(node)) return node.forEach(walk);
      if (!isValidElement(node)) return;
      const el = node as ReactElement<{ children?: ReactNode; fallback?: ReactElement }>;
      if (el.type === Suspense) found.push(el);
      walk(el.props.children);
    };
    walk(element);
    expect(found).toHaveLength(1);
    expect(found[0]!.props.fallback?.type).toBe(OverviewSkeleton);
    const skeleton = renderToStaticMarkup(await settle(<OverviewSkeleton locale="es" />));
    expect(skeleton).toContain('Cargando la ficha…');
    expect(skeleton).toContain('aria-busy="true"');
  });

  it("reads the company's people and account only for Settings", async () => {
    api.user.mockResolvedValue(user({ memberOfId: 'c1' }));
    api.list.mockRejectedValue(new Error('down'));
    await page();
    expect(api.user).toHaveBeenCalledTimes(1);
    expect(api.list).not.toHaveBeenCalled();
    api.user.mockResolvedValue(user());
    api.list.mockResolvedValue({ items: [] });
    await page('settings');
    expect(api.list).toHaveBeenCalledWith({ memberOf: 'u1', pageSize: 100 });
  });

  it('treats an unknown tab as the overview', async () => {
    api.detail.mockResolvedValue(detail());
    expect(await page('nonsense')).toContain('aria-current="page">Overview</a>');
  });

  it('says when there is no such user', async () => {
    api.user.mockResolvedValue(null);
    expect(await page()).toContain('This user doesn&#x27;t exist.');
  });
});
