import { describe, expect, it } from 'vitest';
import { projectAddress } from '../cloud/cloud.storage.js';
import { proposalTotal } from '../proposals/proposal-total.js';
import { toUserDetail, type DetailSource, type DetailUrls } from './user-detail.js';

const urls: DetailUrls = {
  project: (slug) => projectAddress(slug, 'apps.test'),
  menu: (slug) => `https://menu.test/${slug}`,
  bookingPage: (slug) => `https://citas.test/en/${slug}`,
};

const TODAY = '2026-06-01';

const empty = <T>(): { total: number; rows: T[] } => ({ total: 0, rows: [] });

function source(over: Partial<DetailSource> = {}): DetailSource {
  return {
    account: {
      createdAt: new Date('2026-01-02T03:04:05.000Z'),
      registeredAt: null,
      signupApp: 'menu',
      locale: 'EN',
      totpEnabledAt: null,
      memberOf: null,
      _count: { passkeys: 2, meetingRooms: 1, bookingPages: 0, cloudMemberships: 0, menus: 0 },
    },
    sessions: { count: 0, lastActiveAt: null },
    teams: { total: 0, rows: [], storage: new Map(), projects: new Map() },
    projects: empty(),
    proposals: empty(),
    tickets: empty(),
    menuPlan: null,
    menus: empty(),
    meetingRooms: empty(),
    bookingPages: empty(),
    activity: [],
    ...over,
  };
}

describe('toUserDetail', () => {
  it('describes a person with nothing: empty lists, no plan, no activity', () => {
    const detail = toUserDetail(source(), urls, TODAY);
    expect(detail.account).toEqual({
      createdAt: '2026-01-02T03:04:05.000Z',
      registeredAt: null,
      signupApp: 'menu',
      apps: ['meetings', 'menu'],
      twoFactor: false,
      passkeys: 2,
      sessions: 0,
      lastActiveAt: null,
      memberOf: null,
    });
    expect(detail.teams).toEqual({ total: 0, items: [] });
    expect(detail.menuPlan).toBeNull();
    expect(detail.activity).toEqual([]);
  });

  it('answers null for the app of a name that is no longer one', () => {
    const detail = toUserDetail(
      source({ account: { ...source().account, signupApp: 'ageofvelkara' } }),
      urls,
      TODAY,
    );
    expect(detail.account.signupApp).toBeNull();
  });

  it('turns on two-step verification from its date and keeps the real total beside the items', () => {
    const detail = toUserDetail(
      source({
        account: { ...source().account, totpEnabledAt: new Date() },
        tickets: {
          total: 41,
          rows: [
            {
              id: 't1',
              number: 7,
              title: 'Hello',
              status: 'OPEN',
              createdAt: new Date('2026-02-01T00:00:00.000Z'),
            },
          ],
        },
      }),
      urls,
      TODAY,
    );
    expect(detail.account.twoFactor).toBe(true);
    expect(detail.tickets.total).toBe(41);
    expect(detail.tickets.items).toHaveLength(1);
  });

  it('shows a plan only while it has a state, and the team without a subscription as null', () => {
    const withStatus = toUserDetail(
      source({
        menuPlan: {
          status: 'active',
          currentPeriodEnd: new Date('2026-03-01T00:00:00.000Z'),
          cancelAtPeriodEnd: true,
          amountCents: 900,
        },
      }),
      urls,
      TODAY,
    );
    expect(withStatus.menuPlan).toEqual({
      status: 'active',
      currentPeriodEnd: '2026-03-01T00:00:00.000Z',
      cancelAtPeriodEnd: true,
      amountCents: 900,
    });
    const never = toUserDetail(
      source({
        menuPlan: {
          status: null,
          currentPeriodEnd: null,
          cancelAtPeriodEnd: false,
          amountCents: null,
        },
      }),
      urls,
      TODAY,
    );
    expect(never.menuPlan).toBeNull();
  });

  it('builds the public addresses and the proposal totals', () => {
    const detail = toUserDetail(
      source({
        teams: {
          total: 1,
          rows: [
            {
              role: 'OWNER',
              team: {
                id: 'team',
                slug: 'acme',
                name: 'Acme',
                plan: 'FREE',
                subscriptionStatus: null,
                currentPeriodEnd: null,
                cancelAtPeriodEnd: false,
                subscriptionAmountCents: null,
                _count: { members: 3, projects: 1 },
              },
            },
          ],
          storage: new Map([['team', 1024]]),
          projects: new Map([
            [
              'team',
              [
                {
                  id: 'p',
                  slug: 'blog',
                  name: 'Blog',
                  suspendedAt: null,
                  lastDeployedAt: new Date('2026-04-01T00:00:00.000Z'),
                },
              ],
            ],
          ]),
        },
        proposals: {
          total: 1,
          rows: [
            {
              id: 'pr',
              number: 3,
              title: 'Site',
              status: 'SENT',
              currency: 'EUR',
              validUntil: null,
              createdAt: new Date('2026-05-01T00:00:00.000Z'),
              items: [
                { quantity: 2, unitPrice: 100 },
                { quantity: 1, unitPrice: 50 },
              ],
            },
          ],
        },
      }),
      urls,
      TODAY,
    );
    expect(detail.teams.items[0]).toMatchObject({
      subscription: null,
      members: 3,
      storageBytes: 1024,
      projects: {
        total: 1,
        items: [{ url: 'https://blog.apps.test', lastDeployedAt: '2026-04-01T00:00:00.000Z' }],
      },
    });
    expect(detail.proposals.items[0]?.total).toBe(250);
  });
});

describe('proposal expiry', () => {
  it('is true only for a sent proposal past its last day', () => {
    const row = (status: 'SENT' | 'ACCEPTED' | 'DRAFT', day: string | null) => ({
      id: 'x',
      number: 1,
      title: 't',
      status,
      currency: 'EUR',
      validUntil: day ? new Date(`${day}T00:00:00.000Z`) : null,
      createdAt: new Date('2026-05-01T00:00:00.000Z'),
      items: [],
    });
    const detail = toUserDetail(
      source({
        proposals: {
          total: 5,
          rows: [
            row('SENT', '2026-05-31'),
            row('SENT', '2026-06-01'),
            row('SENT', null),
            row('ACCEPTED', '2026-05-31'),
            row('DRAFT', '2026-05-31'),
          ],
        },
      }),
      urls,
      TODAY,
    );
    expect(detail.proposals.items.map((p) => p.expired)).toEqual([
      true,
      false,
      false,
      false,
      false,
    ]);
  });
});

describe('proposalTotal', () => {
  it('adds quantity times unit price, and is 0 without lines', () => {
    expect(proposalTotal([])).toBe(0);
    expect(proposalTotal([{ quantity: 3, unitPrice: 1999 }])).toBe(5997);
  });
});
