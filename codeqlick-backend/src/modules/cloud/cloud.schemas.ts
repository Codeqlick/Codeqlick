import { z } from 'zod';
import { localeSchema, paginationSchema } from '../../common/schemas/common.schemas.js';
import { limitsFor } from './cloud-config.js';
import { exportRange, isCalendarDay, rangeError } from './cloud-events.js';
import { normaliseAddress } from './cloud-runner-report.js';
import { ENV_KEY_PATTERN, ENV_VALUE_MAX } from './cloud-dotenv.js';

const slug = (min: number, max: number) =>
  z
    .string()
    .trim()
    .toLowerCase()
    .min(min)
    .max(max)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Lowercase letters, digits and single dashes');

export const teamSlugSchema = slug(3, 30);
export const projectSlugSchema = slug(3, 40);
const name = z.string().trim().min(1).max(60);

export const teamParamSchema = z.object({ team: teamSlugSchema });
export type TeamParam = z.infer<typeof teamParamSchema>;

// ── Events: filters of the list and the CSV export (architecture 4.13 "Exporting events") ──

const eventDay = z.string().refine(isCalendarDay, 'A date written YYYY-MM-DD');
const eventFilterFields = {
  from: eventDay.optional(),
  to: eventDay.optional(),
  /** Exact (`domain.added`) or a prefix ending in `.` (`domain.`). */
  action: z
    .string()
    .trim()
    .max(60)
    .regex(
      /^[a-z_]+(?:\.[a-z_]+)*\.?$/,
      'An action such as domain.added, or a prefix such as domain.',
    )
    .optional(),
};

/** The list: filters optional, no default period; `from`–`to` checked when both are given. */
export const eventsQuerySchema = paginationSchema
  .extend(eventFilterFields)
  .superRefine((value, context) => {
    const problem = value.from && value.to ? rangeError(value.from, value.to) : null;
    if (problem) context.addIssue({ code: 'custom', path: ['to'], message: problem });
  });
export type EventsQuery = z.infer<typeof eventsQuerySchema>;

/** The export: `from` and `to` always set (by default the last 30 days up to today, Madrid). */
export const eventsExportQuerySchema = z.object(eventFilterFields).transform((value, context) => {
  const { from, to } = exportRange(value);
  const problem = rangeError(from, to);
  if (problem) {
    context.addIssue({ code: 'custom', path: ['to'], message: problem });
    return z.NEVER;
  }
  return { from, to, action: value.action };
});
export type EventsExportQuery = z.infer<typeof eventsExportQuerySchema>;

export const termsSchema = z.object({
  acceptTerms: z.literal(true),
  termsVersion: z.string().min(1).max(20),
});
export type TermsInput = z.infer<typeof termsSchema>;

export const createTeamSchema = termsSchema.extend({ name, slug: teamSlugSchema });
export type CreateTeamInput = z.infer<typeof createTeamSchema>;

export const updateTeamSchema = z
  .object({
    name: name.optional(),
    requireTwoFactor: z.boolean().optional(),
  })
  .refine((v) => v.name !== undefined || v.requireTwoFactor !== undefined, {
    message: 'Send a name or requireTwoFactor',
  });
export type UpdateTeamInput = z.infer<typeof updateTeamSchema>;

export const inviteSchema = z.object({
  email: z.email().max(254).toLowerCase(),
  role: z.enum(['ADMIN', 'MEMBER']),
  locale: localeSchema.default('es'),
});
export type InviteInput = z.infer<typeof inviteSchema>;

export const inviteParamSchema = z.object({ team: teamSlugSchema, id: z.uuid() });
export type InviteParam = z.infer<typeof inviteParamSchema>;

export const inviteTokenParamSchema = z.object({ token: z.string().min(20).max(100) });
export type InviteTokenParam = z.infer<typeof inviteTokenParamSchema>;

export const memberParamSchema = z.object({ team: teamSlugSchema, userId: z.uuid() });
export type MemberParam = z.infer<typeof memberParamSchema>;

export const memberRoleSchema = z.object({ role: z.enum(['OWNER', 'ADMIN', 'MEMBER']) });
export type MemberRoleInput = z.infer<typeof memberRoleSchema>;

export const createTokenSchema = z.object({
  name: z.string().trim().min(1).max(80),
  teamSlug: teamSlugSchema.optional(),
  expiresInDays: z.union([z.literal(30), z.literal(90), z.literal(365), z.null()]),
  /** Read only: GET, HEAD and OPTIONS alone (decision 61). */
  readOnly: z.boolean().default(false),
});
export type CreateTokenInput = z.infer<typeof createTokenSchema>;

export const deviceStartSchema = z.object({
  clientName: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .regex(/^[\p{L}\p{N} ._@()-]+$/u, 'Letters, digits, spaces and . _ @ ( ) -'),
});
export type DeviceStartInput = z.infer<typeof deviceStartSchema>;

export const devicePollSchema = z.object({ deviceCode: z.string().min(20).max(100) });
export type DevicePollInput = z.infer<typeof devicePollSchema>;

export const userCodeParamSchema = z.object({
  userCode: z
    .string()
    .toUpperCase()
    .transform((value) => value.replace(/[^A-Z0-9]/g, ''))
    .pipe(z.string().length(8)),
});
export type UserCodeParam = z.infer<typeof userCodeParamSchema>;

export const deviceDecisionSchema = z.object({ approve: z.boolean() });
export type DeviceDecisionInput = z.infer<typeof deviceDecisionSchema>;

export const createProjectSchema = z.object({ name, slug: projectSlugSchema });
export type CreateProjectInput = z.infer<typeof createProjectSchema>;

export const updateProjectSchema = z
  .object({ name: name.optional(), productionChecks: z.boolean().optional() })
  .refine((v) => v.name !== undefined || v.productionChecks !== undefined, {
    message: 'Send a name or productionChecks',
  });
export type UpdateProjectInput = z.infer<typeof updateProjectSchema>;

/** Moving a project to another team (architecture 4.13, decision 58): the target's slug. */
export const transferProjectSchema = z.object({ team: teamSlugSchema });
export type TransferProjectInput = z.infer<typeof transferProjectSchema>;

export const deploymentParamSchema = z.object({ id: z.uuid(), deploymentId: z.uuid() });
export type DeploymentParam = z.infer<typeof deploymentParamSchema>;

/** `?with=production|<deploymentId>` of a comparison (production when left out). */
export const compareQuerySchema = z.object({
  with: z.union([z.literal('production'), z.uuid()]).default('production'),
});
export type CompareQuery = z.infer<typeof compareQuerySchema>;

const optionalText = (max: number) =>
  z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.string().trim().max(max).optional(),
  );

/** The biggest `codeqlick.json` any plan takes (the field is refused above it before parsing). */
const CONFIG_FIELD_MAX = limitsFor('PRO').bytes;

/** The text fields of a deployment's multipart upload. */
export const deploymentFieldsSchema = z.object({
  target: z.enum(['preview', 'production']).default('preview'),
  message: optionalText(200),
  commit: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[0-9a-f]{4,40}$/, 'A commit hash')
      .optional(),
  ),
  branch: optionalText(100),
  /** The text of `codeqlick.json` (architecture 4.13); the plan's size is checked when parsing. */
  config: z.string().max(CONFIG_FIELD_MAX).optional(),
});
export type DeploymentFields = z.infer<typeof deploymentFieldsSchema>;

export const domainNameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .transform((value) => value.replace(/\.+$/, ''))
  .pipe(
    z
      .string()
      .max(253)
      .regex(
        /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/,
        'A domain such as docs.example.com',
      ),
  );

export const createDomainSchema = z.object({ name: domainNameSchema });
export type CreateDomainInput = z.infer<typeof createDomainSchema>;

/** `PATCH /cloud/projects/:id/domains/:domainId`: the Surface monitor's switch (decision 147). */
export const updateDomainSchema = z.object({ surfaceMonitor: z.boolean() });
export type UpdateDomainInput = z.infer<typeof updateDomainSchema>;

export const domainParamSchema = z.object({ id: z.uuid(), domainId: z.uuid() });
export type DomainParam = z.infer<typeof domainParamSchema>;

export const reportSchema = z.object({
  url: z.url().max(2048),
  reason: z.enum(['PHISHING', 'MALWARE', 'ILLEGAL', 'COPYRIGHT', 'SEXUAL', 'SPAM', 'OTHER']),
  details: z.string().trim().min(10).max(2000),
  email: z.email().max(254),
  website: z.string().max(0).optional(),
});
export type ReportInput = z.infer<typeof reportSchema>;

export const adminListSchema = z.object({
  q: z.string().trim().max(100).optional(),
  suspended: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export type AdminListQuery = z.infer<typeof adminListSchema>;

export const reportsQuerySchema = z.object({
  status: z.enum(['OPEN', 'CLOSED']).default('OPEN'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export type ReportsQuery = z.infer<typeof reportsQuerySchema>;

export const suspendSchema = z.object({ reason: z.string().trim().min(5).max(500) });
export type SuspendInput = z.infer<typeof suspendSchema>;

export const closeReportSchema = z.object({ note: z.string().trim().max(1000).optional() });
export type CloseReportInput = z.infer<typeof closeReportSchema>;

// ── Forms (phase 1b) ─────────────────────────────────────────────────────────────────────────

const recipientIds = z.array(z.uuid()).min(1).max(5);

export const createFormSchema = z.object({
  name: z.string().trim().min(1).max(60),
  notify: z.boolean().default(true),
  spamFilter: z.boolean().default(true),
  recipientIds,
});
export type CreateFormInput = z.infer<typeof createFormSchema>;

export const updateFormSchema = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  enabled: z.boolean().optional(),
  notify: z.boolean().optional(),
  spamFilter: z.boolean().optional(),
  recipientIds: recipientIds.optional(),
});
export type UpdateFormInput = z.infer<typeof updateFormSchema>;

export const formParamSchema = z.object({ id: z.uuid(), formId: z.uuid() });
export type FormParam = z.infer<typeof formParamSchema>;

export const submissionParamSchema = z.object({
  id: z.uuid(),
  formId: z.uuid(),
  submissionId: z.uuid(),
});
export type SubmissionParam = z.infer<typeof submissionParamSchema>;

export const submissionsQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  /** `true`: the spam view; `false` (default): the inbox. */
  spam: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .default(false),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export type SubmissionsQuery = z.infer<typeof submissionsQuerySchema>;

export const markSpamSchema = z.object({ spam: z.boolean() });
export type MarkSpamInput = z.infer<typeof markSpamSchema>;

export const formKeyParamSchema = z.object({ key: z.string().regex(/^cqf_[\w-]{20,30}$/) });
export type FormKeyParam = z.infer<typeof formKeyParamSchema>;

// ── Monitors and status pages (phase 1b) ─────────────────────────────────────────────────────

const alertIds = z.array(z.uuid()).min(1).max(10);
/** HTTP monitors' text check: 1–100 characters, no line breaks, compared case-sensitively. */
const keyword = z
  .string()
  .regex(/^[^\r\n]*$/, 'The text cannot have line breaks')
  .trim()
  .min(1)
  .max(100);
const keywordMode = z.enum(['CONTAINS', 'NOT_CONTAINS']);
/** Slow-response threshold in ms (HTTP monitors; null switches it off). */
const slowMs = z.number().int().min(500).max(14_000).nullable().optional();

export const createMonitorSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('HTTP'),
    name: z.string().trim().min(1).max(60),
    url: z.url().max(2048),
    keyword: keyword.optional(),
    keywordMode: keywordMode.default('CONTAINS'),
    slowMs,
    projectId: z.uuid().optional(),
    alertIds,
  }),
  z.object({
    kind: z.literal('HEARTBEAT'),
    name: z.string().trim().min(1).max(60),
    periodMinutes: z
      .number()
      .int()
      .min(1)
      .max(7 * 24 * 60),
    graceMinutes: z
      .number()
      .int()
      .min(1)
      .max(24 * 60),
    // Only HTTP monitors check text on the page.
    keyword: z.undefined({ error: 'Heartbeats cannot check text on a page' }).optional(),
    slowMs,
    projectId: z.uuid().optional(),
    alertIds,
  }),
]);
export type CreateMonitorInput = z.infer<typeof createMonitorSchema>;

export const updateMonitorSchema = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  enabled: z.boolean().optional(),
  url: z.url().max(2048).optional(),
  /** `null` switches the text check off. */
  keyword: keyword.nullable().optional(),
  keywordMode: keywordMode.optional(),
  periodMinutes: z
    .number()
    .int()
    .min(1)
    .max(7 * 24 * 60)
    .optional(),
  graceMinutes: z
    .number()
    .int()
    .min(1)
    .max(24 * 60)
    .optional(),
  slowMs,
  alertIds: alertIds.optional(),
});
export type UpdateMonitorInput = z.infer<typeof updateMonitorSchema>;

export const heartbeatParamSchema = z.object({ key: z.string().regex(/^cqh_[\w-]{20,30}$/) });
export type HeartbeatParam = z.infer<typeof heartbeatParamSchema>;

export const heartbeatQuerySchema = z.object({ status: z.enum(['ok', 'fail']).optional() });
export type HeartbeatQuery = z.infer<typeof heartbeatQuerySchema>;

export const statusPageSchema = z.object({
  enabled: z.boolean(),
  title: z.string().trim().min(1).max(80),
  intro: z.string().trim().max(500).optional(),
  items: z
    .array(z.object({ monitorId: z.uuid(), label: z.string().trim().min(1).max(60) }))
    .max(20),
  /** Email subscriptions (decision 105); omitted keeps them as they are. */
  subscriptions: z.boolean().optional(),
});
export type StatusPageInput = z.infer<typeof statusPageSchema>;

export const statusTeamParamSchema = z.object({ team: teamSlugSchema });

// ── Status page email subscriptions (architecture 4.13, decision 105) ──

export const statusSubscribeSchema = z
  .object({
    email: z.email().max(254),
    locale: localeSchema,
    acceptPrivacy: z.literal(true),
    /** Honeypot: humans never see this field, bots fill it in. */
    website: z.string().max(500).optional(),
  })
  .strict();
export type StatusSubscribeInput = z.infer<typeof statusSubscribeSchema>;

/** A confirmation or unsubscribe token; an unknown one is answered by the service. */
const subscriberToken = z.string().trim().min(1).max(200);
export const statusSubscriberTokenSchema = z.object({ token: subscriberToken }).strict();
export type StatusSubscriberTokenInput = z.infer<typeof statusSubscriberTokenSchema>;
export const statusSubscriberTokenParamSchema = z.object({ token: subscriberToken });

export const statusSubscribersQuerySchema = paginationSchema.extend({
  status: z.enum(['PENDING', 'ACTIVE', 'UNSUBSCRIBED']).optional(),
});
export type StatusSubscribersQuery = z.infer<typeof statusSubscribersQuerySchema>;

export const teamSubscriberParamSchema = z.object({ team: teamSlugSchema, id: z.uuid() });
export type TeamSubscriberParam = z.infer<typeof teamSubscriberParamSchema>;
/** `<project slug>.svg`, the README badge's file name. */
export const badgeFileParamSchema = z.object({
  file: z
    .string()
    .trim()
    .toLowerCase()
    .max(44)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*\.svg$/, 'A project slug followed by .svg')
    .refine((file) => file.length - '.svg'.length >= 3, 'A project slug followed by .svg'),
});
export type BadgeFileParam = z.infer<typeof badgeFileParamSchema>;

const noticeTitle = z.string().trim().min(1).max(120);
/** Plain text, line breaks kept (architecture 4.13, Notices). */
const noticeBody = z.string().trim().min(1).max(2000);
const noticeMonitorIds = z
  .array(z.uuid())
  .min(1)
  .max(20)
  .refine((ids) => new Set(ids).size === ids.length, 'Each monitor only once');
const noticeState = z.enum([
  'INVESTIGATING',
  'IDENTIFIED',
  'MONITORING',
  'RESOLVED',
  'SCHEDULED',
  'IN_PROGRESS',
  'COMPLETED',
]);
const noticeTime = z.iso.datetime({ offset: true });

export const createStatusNoticeSchema = z.object({
  kind: z.enum(['INCIDENT', 'MAINTENANCE']),
  title: noticeTitle,
  monitorIds: noticeMonitorIds,
  body: noticeBody,
  state: noticeState.optional(),
  startsAt: noticeTime.optional(),
  endsAt: noticeTime.optional(),
});
export type CreateStatusNoticeInput = z.infer<typeof createStatusNoticeSchema>;

export const updateStatusNoticeSchema = z.object({
  title: noticeTitle.optional(),
  monitorIds: noticeMonitorIds.optional(),
  startsAt: noticeTime.optional(),
  endsAt: noticeTime.optional(),
});
export type UpdateStatusNoticeInput = z.infer<typeof updateStatusNoticeSchema>;

export const statusNoticeUpdateSchema = z.object({
  body: noticeBody,
  state: noticeState.optional(),
});
export type StatusNoticeUpdateInput = z.infer<typeof statusNoticeUpdateSchema>;

export const statusNoticesQuerySchema = z.object({
  open: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export type StatusNoticesQuery = z.infer<typeof statusNoticesQuerySchema>;

// ── Website check API (phase 1b) ─────────────────────────────────────────────────────────────

export const runAuditSchema = z.object({
  url: z.url().max(2048),
  teamSlug: teamSlugSchema,
  locale: localeSchema.default('en'),
});
export type RunAuditInput = z.infer<typeof runAuditSchema>;

// ── Builds from Git (phase 2) ────────────────────────────────────────────────────────────────

/** A folder inside the repository: relative, no `..`, no leading slash. */
const relativeDir = z
  .string()
  .trim()
  .max(200)
  .transform((value) => value.replace(/^\.?\/+|\/+$/g, ''))
  .pipe(
    z
      .string()
      .refine(
        (value) => !value.split('/').some((part) => part === '..' || part === '.'),
        'A folder inside the repository',
      )
      .refine((value) => /^[\w@.+\-/ ]*$/.test(value), 'Letters, digits and . _ - / only'),
  );
const command = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .refine((value) => !/[\r\n]/.test(value), 'One line');

/** A branch name, as the project's settings take it. */
const branchName = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[\w./-]+$/, 'A branch name');

export const installUrlQuerySchema = z.object({
  teamSlug: teamSlugSchema,
  /** The project to come back to after installing. */
  projectSlug: projectSlugSchema.optional(),
});
export type InstallUrlQuery = z.infer<typeof installUrlQuerySchema>;

export const linkInstallationSchema = z.object({
  installationId: z.coerce.number().int().positive(),
  code: z.string().min(1).max(200),
  state: z.string().min(10).max(1000),
});
export type LinkInstallationInput = z.infer<typeof linkInstallationSchema>;

export const reposQuerySchema = z.object({ installationId: z.coerce.number().int().positive() });
export type ReposQuery = z.infer<typeof reposQuerySchema>;

/** The repository, branch and root folder to suggest build settings for (decision 75). */
export const detectQuerySchema = z.object({
  installationId: z.coerce.number().int().positive(),
  repoId: z.coerce.number().int().positive(),
  branch: branchName,
  rootDir: relativeDir.default(''),
});
export type DetectQuery = z.infer<typeof detectQuerySchema>;

export const gitSettingsSchema = z.object({
  installationId: z.coerce.number().int().positive(),
  repoId: z.coerce.number().int().positive(),
  branch: branchName,
  rootDir: relativeDir.optional(),
  installCommand: command.optional(),
  buildCommand: command.optional(),
  outputDir: relativeDir.optional(),
  nodeVersion: z.enum(['20', '22', '24']).optional(),
  buildBranches: z.boolean().optional(),
  buildPullRequests: z.boolean().optional(),
  previewChecks: z.boolean().optional(),
  onlyRootChanges: z.boolean().optional(),
});
export type GitSettingsInput = z.infer<typeof gitSettingsSchema>;

const envKey = z.string().trim().regex(ENV_KEY_PATTERN, 'Upper-case letters, digits and _');

/**
 * Whether a name is one Git would take for a branch (`git check-ref-format`, simplified): no
 * whitespace or control characters, none of `~ ^ : ? * [ \`, no `..`, `//` or `@{`, no part that
 * starts with `.` or ends with `.lock`, not starting with `-` or `/`, not ending with `/` or `.`,
 * and not `@` alone.
 */
export function isGitBranchName(name: string): boolean {
  if (name === '@') return false;
  if (/[\s\p{Cc}~^:?*\\]/u.test(name) || name.includes('[')) return false;
  if (name.includes('..') || name.includes('//') || name.includes('@{')) return false;
  if (name.startsWith('-') || name.startsWith('/') || name.endsWith('/') || name.endsWith('.')) {
    return false;
  }
  return name.split('/').every((part) => !part.startsWith('.') && !part.endsWith('.lock'));
}

/** A Git branch a preview variable is only for (architecture 4.13). */
export const envBranchSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine(isGitBranchName, 'A Git branch name');

export const envVarSchema = z
  .object({
    key: envKey,
    value: z.string().max(ENV_VALUE_MAX),
    production: z.boolean(),
    preview: z.boolean(),
    branch: envBranchSchema.optional(),
  })
  .refine((v) => v.production || v.preview, {
    message: 'For production, previews or both',
    path: ['production'],
  })
  .refine((v) => v.branch === undefined || (!v.production && v.preview), {
    message: 'A branch variable is for previews only',
    path: ['branch'],
  });
export type EnvVarInput = z.infer<typeof envVarSchema>;

export const envKeyQuerySchema = z.object({
  key: envKey,
  branch: envBranchSchema.optional(),
});
export type EnvKeyQuery = z.infer<typeof envKeyQuerySchema>;

/** The largest `.env` file imported at once (architecture 4.13). */
export const ENV_IMPORT_MAX_BYTES = 256 * 1024;

export const envImportSchema = z
  .object({
    content: z
      .string()
      .max(ENV_IMPORT_MAX_BYTES)
      .refine((text) => Buffer.byteLength(text, 'utf8') <= ENV_IMPORT_MAX_BYTES, 'At most 256 KB'),
    production: z.boolean(),
    preview: z.boolean(),
    overwrite: z.boolean(),
  })
  .refine((v) => v.production || v.preview, {
    message: 'For production, previews or both',
    path: ['production'],
  });
export type EnvImportInput = z.infer<typeof envImportSchema>;

export const manualBuildSchema = z.object({
  branch: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(/^[\w./-]+$/)
    .optional(),
  noCache: z.boolean().optional(),
});
export type ManualBuildInput = z.infer<typeof manualBuildSchema>;

/** Scheduled rebuilds, Madrid time (architecture 4.13, decision 65). */
const rebuildMinute = z.number().int().min(0).max(59);
const rebuildHour = z.number().int().min(0).max(23);
export const rebuildScheduleSchema = z.discriminatedUnion('frequency', [
  z.object({ frequency: z.literal('off') }),
  z.object({ frequency: z.literal('hourly'), minute: rebuildMinute }),
  z.object({ frequency: z.literal('daily'), minute: rebuildMinute, hour: rebuildHour }),
  z.object({
    frequency: z.literal('weekly'),
    minute: rebuildMinute,
    hour: rebuildHour,
    weekday: z.number().int().min(1).max(7),
  }),
]);
export type RebuildScheduleInput = z.infer<typeof rebuildScheduleSchema>;

export const buildParamSchema = z.object({
  id: z.uuid(),
  number: z.coerce.number().int().positive(),
});
export type BuildParam = z.infer<typeof buildParamSchema>;

export const logQuerySchema = z.object({ after: z.coerce.number().int().min(0).default(0) });
export type LogQuery = z.infer<typeof logQuerySchema>;

export const claimSchema = z.object({ builder: z.string().trim().min(1).max(60) });
export type ClaimInput = z.infer<typeof claimSchema>;

export const builderBuildParamSchema = z.object({ id: z.uuid() });
export type BuilderBuildParam = z.infer<typeof builderBuildParamSchema>;

export const finishSchema = z.object({
  status: z.enum(['succeeded', 'failed']),
  error: z.string().max(500).optional(),
  /** The build root's `codeqlick.json` (architecture 4.13). */
  config: z.string().max(CONFIG_FIELD_MAX).optional(),
});
export type FinishInput = z.infer<typeof finishSchema>;

// ── Build notifications (decision 43) ────────────────────────────────────────────────────────

const channelName = z.string().trim().min(1).max(60);
const channelUrl = z.url().max(2048);
const channelRecipients = z.array(z.uuid()).min(1).max(10);
const channelEvents = {
  buildFailed: z.boolean().optional(),
  buildSucceeded: z.boolean().optional(),
  previews: z.boolean().optional(),
  // Form submissions (decision 63): Slack, Discord and webhooks only, checked by the service.
  formSubmitted: z.boolean().optional(),
  formIds: z.array(z.uuid()).max(20).optional(),
  /** Slack, Discord and webhooks only (decision 64). */
  monitorAlerts: z.boolean().optional(),
  locale: localeSchema.optional(),
};

export const createChannelSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('EMAIL'),
    name: channelName,
    recipientIds: channelRecipients,
    ...channelEvents,
  }),
  z.object({
    kind: z.enum(['SLACK', 'DISCORD', 'WEBHOOK']),
    name: channelName,
    url: channelUrl,
    ...channelEvents,
  }),
]);
export type CreateChannelInput = z.infer<typeof createChannelSchema>;

export const updateChannelSchema = z.object({
  name: channelName.optional(),
  enabled: z.boolean().optional(),
  url: channelUrl.optional(),
  recipientIds: channelRecipients.optional(),
  ...channelEvents,
});
export type UpdateChannelInput = z.infer<typeof updateChannelSchema>;

export const channelParamSchema = z.object({ id: z.uuid(), channelId: z.uuid() });
export type ChannelParam = z.infer<typeof channelParamSchema>;

// ── Deploy hooks (decision 51) ───────────────────────────────────────────────────────────────

export const createHookSchema = z.object({
  name: z.string().trim().min(1).max(60),
  branch: manualBuildSchema.shape.branch,
});
export type CreateHookInput = z.infer<typeof createHookSchema>;

export const hookParamSchema = z.object({ id: z.uuid(), hookId: z.uuid() });
export type HookParam = z.infer<typeof hookParamSchema>;

/** "Send a test": a sample build (the default) or a sample form submission. No body is a build. */
export const testChannelSchema = z
  .object({ event: z.enum(['build', 'form']).default('build') })
  .default({ event: 'build' });
export type TestChannelInput = z.infer<typeof testChannelSchema>;

// ── Web analytics (architecture 4.13 "Web analytics", decision 44) ──────────────────────────

export const analyticsQuerySchema = z.object({
  period: z.enum(['24h', '7d', '30d', '90d', '365d']).default('7d'),
});
export type AnalyticsQuery = z.infer<typeof analyticsQuerySchema>;

export const analyticsSwitchSchema = z.object({ enabled: z.boolean() });
export type AnalyticsSwitchInput = z.infer<typeof analyticsSwitchSchema>;

// ── Key-value store (architecture 4.13 "Key-value store", decision 45) ──────────────────────

export const kvKeySchema = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[A-Za-z0-9._:-]+$/, 'Letters, digits, ".", "_", "-" and ":"');

export const kvParamSchema = z.object({ id: z.uuid(), key: kvKeySchema });
export type KvParam = z.infer<typeof kvParamSchema>;

export const kvPublicParamSchema = z.object({ slug: projectSlugSchema, key: kvKeySchema });
export type KvPublicParam = z.infer<typeof kvPublicParamSchema>;

export const kvListQuerySchema = z.object({
  prefix: z.string().max(256).optional(),
  cursor: kvKeySchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type KvListQuery = z.infer<typeof kvListQuerySchema>;

const kvTtl = z
  .number()
  .int()
  .min(1)
  .max(365 * 86_400)
  .optional();

export const kvPutSchema = z.object({ value: z.json(), ttl: kvTtl });
export type KvPutInput = z.infer<typeof kvPutSchema>;

export const kvIncrSchema = z.object({
  by: z.number().int().min(-1e12).max(1e12).default(1),
  ttl: kvTtl,
});
export type KvIncrInput = z.infer<typeof kvIncrSchema>;

// ── Plans and billing (architecture 4.13 "Plans and billing", decision 46) ─────────────────

export const billingLinkSchema = z.object({ locale: localeSchema.default('en') });
export type BillingLinkInput = z.infer<typeof billingLinkSchema>;

// ── Managed databases (architecture 4.13 "Databases", decision 47) ──────────────────────────

export const createDatabaseSchema = z.object({ name: z.string().trim().min(1).max(40) });
export type CreateDatabaseInput = z.infer<typeof createDatabaseSchema>;

export const databaseParamSchema = z.object({ id: z.uuid(), databaseId: z.uuid() });
export type DatabaseParam = z.infer<typeof databaseParamSchema>;

// ── Object storage (architecture 4.13 "Object storage", decision 48) ────────────────────────

export const createBucketSchema = z.object({
  name: z
    .string()
    .trim()
    .toLowerCase()
    .min(3)
    .max(63)
    .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/, 'Lowercase letters, digits and dashes'),
});
export type CreateBucketInput = z.infer<typeof createBucketSchema>;

export const bucketParamSchema = z.object({ id: z.uuid(), bucketId: z.uuid() });
export type BucketParam = z.infer<typeof bucketParamSchema>;

export const bucketKeyParamSchema = bucketParamSchema.extend({ keyId: z.uuid() });
export type BucketKeyParam = z.infer<typeof bucketKeyParamSchema>;

export const createBucketKeySchema = z.object({
  name: z.string().trim().min(1).max(60),
  write: z.boolean().default(false),
});
export type CreateBucketKeyInput = z.infer<typeof createBucketKeySchema>;

// ── Public buckets and CORS rules (architecture 4.13 "Object storage", decision 111) ────────

export const CORS_METHODS = ['GET', 'HEAD', 'PUT', 'POST', 'DELETE'] as const;
export type CorsMethod = (typeof CORS_METHODS)[number];

/** `*` or an origin `http(s)://host[:port]`, lowercased, without a path. */
const corsOriginSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(200)
  .regex(
    /^(?:\*|https?:\/\/(?:\*\.)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*(?::\d{1,5})?)$/,
    'An origin such as https://example.com, or *',
  );

const corsHeaderSchema = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^(?:\*|[A-Za-z0-9-]+)$/, 'A header name, or *');

export const corsRuleSchema = z.object({
  origins: z
    .array(corsOriginSchema)
    .min(1)
    .max(10)
    .transform((list) => [...new Set(list)]),
  methods: z
    .array(z.enum(CORS_METHODS))
    .min(1)
    .max(5)
    .default(['GET', 'HEAD'])
    .transform((list) => CORS_METHODS.filter((method) => list.includes(method))),
  headers: z
    .array(corsHeaderSchema)
    .max(20)
    .default(['*'])
    .transform((list) => [...new Set(list)]),
  exposeHeaders: z
    .array(corsHeaderSchema)
    .max(20)
    .default(['ETag'])
    .transform((list) => [...new Set(list)]),
  maxAge: z.number().int().min(0).max(86_400).default(3600),
});
export type CorsRule = z.output<typeof corsRuleSchema>;

export const updateBucketSchema = z
  .object({
    public: z.boolean().optional(),
    cors: corsRuleSchema.nullable().optional(),
  })
  .refine((input) => input.public !== undefined || input.cors !== undefined, {
    message: 'Nothing to change',
  });
export type UpdateBucketInput = z.infer<typeof updateBucketSchema>;

/** A shared link's token; a malformed one is answered like an unknown one (404), not as a 400. */
export const analyticsShareTokenSchema = z.string().regex(/^cqa_[A-Za-z0-9_-]{32}$/);

// ── Password protection (architecture 4.13 "Password protection", decision 50) ─────────────

export const protectionSchema = z.object({
  mode: z.enum(['OFF', 'PREVIEWS', 'ALL']),
  /** Write-only; empty or left out keeps the current one. */
  password: z.preprocess(
    (value) => (value === '' || value === null ? undefined : value),
    z.string().min(8).max(128).optional(),
  ),
  days: z.union([z.literal(1), z.literal(7), z.literal(30)]).optional(),
});
export type ProtectionInput = z.infer<typeof protectionSchema>;

export const protectionTicketQuerySchema = z.object({
  host: z
    .string()
    .trim()
    .toLowerCase()
    .min(1)
    .max(253)
    .transform((host) => host.replace(/\.+$/, '')),
});
export type ProtectionTicketQuery = z.infer<typeof protectionTicketQuerySchema>;

/** `POST /cloud/config/check`: a `codeqlick.json` checked against a team's plan, nothing kept. */
export const configCheckSchema = z.object({
  teamSlug: teamSlugSchema,
  config: z.string().max(1024 * 1024),
});
export type ConfigCheckInput = z.infer<typeof configCheckSchema>;

// ── Preview comments (architecture 4.13 "Preview comments", decision 111) ───────────────────

/** A path on the same address: `/`, no `//` or `/\` start, no control characters or spaces. */
export const commentPathSchema = z
  .string()
  .min(1)
  .max(1000)
  .refine(
    (path) =>
      path.startsWith('/') &&
      !path.startsWith('//') &&
      !path.startsWith('/\\') &&
      ![...path].some((char) => char.charCodeAt(0) <= 0x20 || char.charCodeAt(0) === 0x7f),
    'A path on the preview, starting with /',
  );

const commentBodySchema = z.string().trim().min(1).max(2000);
const mentionsSchema = z
  .array(z.uuid())
  .max(10)
  .default([])
  .transform((list) => [...new Set(list)]);

export const commentInputSchema = z.object({ body: commentBodySchema, mentions: mentionsSchema });
export type CommentInput = z.output<typeof commentInputSchema>;

export const createThreadSchema = commentInputSchema.extend({
  path: commentPathSchema,
  x: z.number().min(0).max(100),
  y: z.number().min(0).max(100),
  selector: z.string().trim().min(1).max(500).nullable().optional(),
  viewportWidth: z.number().int().min(200).max(10_000).nullable().optional(),
});
export type CreateThreadInput = z.output<typeof createThreadSchema>;

export const resolveThreadSchema = z.object({ resolved: z.boolean() });
export type ResolveThreadInput = z.infer<typeof resolveThreadSchema>;

export const commentsQuerySchema = z.object({
  status: z.enum(['open', 'resolved', 'all']).default('open'),
  deploymentId: z.uuid().optional(),
  path: commentPathSchema.optional(),
});
export type CommentsQuery = z.infer<typeof commentsQuerySchema>;

export const commentSessionSchema = z.object({
  deploymentId: z.uuid(),
  path: commentPathSchema.default('/'),
});
export type CommentSessionInput = z.output<typeof commentSessionSchema>;

export const threadParamSchema = z.object({ id: z.uuid(), threadId: z.uuid() });
export type ThreadParam = z.infer<typeof threadParamSchema>;

export const commentParamSchema = threadParamSchema.extend({ commentId: z.uuid() });
export type CommentParam = z.infer<typeof commentParamSchema>;

export const overlayThreadParamSchema = z.object({ threadId: z.uuid() });
export type OverlayThreadParam = z.infer<typeof overlayThreadParamSchema>;

export const overlayCommentParamSchema = overlayThreadParamSchema.extend({ commentId: z.uuid() });
export type OverlayCommentParam = z.infer<typeof overlayCommentParamSchema>;

// ── The apps' machines' runners (architecture 8.5, slice 2) ─────────────────────────────────

const runnerAddress = z
  .string()
  .trim()
  .max(60)
  .transform((value, ctx) => {
    const address = normaliseAddress(value);
    if (!address) {
      ctx.addIssue({ code: 'custom', message: 'An IPv4 or IPv6 address' });
      return z.NEVER;
    }
    return address;
  });
/** The SHA-256 of the runner's token, in hex: what its playbook prints. */
const runnerFingerprint = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[0-9a-f]{64}$/, 'The 64 hexadecimal characters of the token SHA-256');

export const runnerCreateSchema = z.object({
  name,
  machine: z.enum(['OWNER', 'USERS']),
  address: runnerAddress,
  fingerprint: runnerFingerprint,
});
export type RunnerCreateInput = z.infer<typeof runnerCreateSchema>;

export const runnerUpdateSchema = z
  .object({
    name: name.optional(),
    address: runnerAddress.optional(),
    /** `null` stops trusting the runner at once. */
    fingerprint: runnerFingerprint.nullable().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, 'Nothing to change');
export type RunnerUpdateInput = z.infer<typeof runnerUpdateSchema>;
