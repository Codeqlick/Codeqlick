import type { EmailOptOutKind } from '../../generated/prisma/client.js';
import type { UnsubscribeKind } from './unsubscribe-token.js';

/**
 * The optional emails a person can switch off (architecture 4.3 "Email settings", decision 152).
 * The first two are columns of `User`; the Cloud kinds are opt-out rows in `UserEmailOptOut`.
 */
export const COLUMN_EMAIL_KINDS = ['weeklyDigest', 'monthlyReport'] as const;
export const CLOUD_EMAIL_KINDS = [
  'cloudUsage',
  'cloudProductionChecks',
  'cloudSurface',
  'cloudMentions',
  'cloudMonitors',
  'cloudBuilds',
  'cloudForms',
] as const satisfies readonly EmailOptOutKind[];

export const EMAIL_KINDS = [...COLUMN_EMAIL_KINDS, ...CLOUD_EMAIL_KINDS] as const;
export type EmailKind = (typeof EMAIL_KINDS)[number];
export type ColumnEmailKind = (typeof COLUMN_EMAIL_KINDS)[number];
export type CloudEmailKind = (typeof CLOUD_EMAIL_KINDS)[number];

export function isColumnKind(kind: EmailKind): kind is ColumnEmailKind {
  return (COLUMN_EMAIL_KINDS as readonly string[]).includes(kind);
}

/** The kind each unsubscribe token (and `GET` / `PUT /email/preferences`) is about. */
export const KIND_OF_TOKEN: Record<UnsubscribeKind, EmailKind> = {
  digest: 'weeklyDigest',
  report: 'monthlyReport',
  'cloud-usage': 'cloudUsage',
  'cloud-production-checks': 'cloudProductionChecks',
  'cloud-surface': 'cloudSurface',
  'cloud-mentions': 'cloudMentions',
  'cloud-monitors': 'cloudMonitors',
  'cloud-builds': 'cloudBuilds',
  'cloud-forms': 'cloudForms',
};
