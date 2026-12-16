/**
 * The account site's notifications page (architecture 6.5, "Email settings" in 4.3, decision 152):
 * which optional emails belong to which app, which apps the person sees, and what is always sent.
 * Pure helpers, shared by the Server Component and tested on their own.
 */
import type { AccountApp, EmailSettingKind } from '@/lib/api/types';

/** An item of the read-only "Always sent" list (messages `AccountSite.notifications.always`). */
export type AlwaysSentId =
  'security' | 'account' | 'welcome' | 'portal' | 'cloud' | 'citas' | 'menu';

export type EmailGroupId = 'portal' | 'cloud' | 'citas' | 'menu';

export type EmailGroup = {
  id: EmailGroupId;
  /** The switchable emails of the app (none for Citas and Menu: only their always-sent list). */
  kinds: EmailSettingKind[];
  /** The read-only "Always sent" items under the group. */
  always: AlwaysSentId[];
};

/** Every app's list begins with these: security, account changes, welcome and confirmations. */
const ALWAYS_EVERY: AlwaysSentId[] = ['security', 'account', 'welcome'];

const GROUPS: EmailGroup[] = [
  {
    id: 'portal',
    kinds: ['weeklyDigest', 'monthlyReport'],
    always: [...ALWAYS_EVERY, 'portal'],
  },
  {
    id: 'cloud',
    kinds: [
      'cloudUsage',
      'cloudProductionChecks',
      'cloudSurface',
      'cloudMentions',
      'cloudMonitors',
      'cloudBuilds',
      'cloudForms',
    ],
    always: [...ALWAYS_EVERY, 'cloud'],
  },
  { id: 'citas', kinds: [], always: [...ALWAYS_EVERY, 'citas'] },
  { id: 'menu', kinds: [], always: [...ALWAYS_EVERY, 'menu'] },
];

/** The kinds that exist, in the order the page lists them. */
export const EMAIL_SETTING_KINDS: EmailSettingKind[] = GROUPS.flatMap((group) => group.kinds);

/** The app of `GET /auth/apps` whose group lists it; Meetings sends no email, so it has none. */
function groupOf(app: AccountApp['app']): EmailGroupId | null {
  if (app === 'admin' || app === 'portal') return 'portal';
  if (app === 'cloud' || app === 'citas' || app === 'menu') return app;
  return null;
}

/**
 * The groups of the apps the person uses, in the page's order (Client portal for `portal` or
 * `admin`, once). Empty when none of their apps sends email.
 */
export function visibleEmailGroups(apps: Pick<AccountApp, 'app'>[]): EmailGroup[] {
  const used = new Set(apps.map((entry) => groupOf(entry.app)));
  return GROUPS.filter((group) => used.has(group.id));
}

/** Whether the page has a switch at all (a group of only always-sent mail has none). */
export function hasSwitches(groups: EmailGroup[]): boolean {
  return groups.some((group) => group.kinds.length > 0);
}

/**
 * Cloud's recipient pickers: the label of a member, marked "emails off" when they turned the
 * kind off (the API tells ADMIN and OWNER callers only, so without `emailOff` nothing is marked).
 */
export function memberOptionLabel(
  member: { name: string; email: string; emailOff?: readonly string[] },
  kind: string,
  offLabel: string,
): string {
  const base = `${member.name} · ${member.email}`;
  return member.emailOff?.includes(kind) ? `${base} (${offLabel})` : base;
}

/** Whether any listed member has the kind off (to show the "Your email settings" link). */
export function anyEmailOff(
  members: ReadonlyArray<{ emailOff?: readonly string[] }>,
  kind: string,
): boolean {
  return members.some((member) => member.emailOff?.includes(kind));
}
