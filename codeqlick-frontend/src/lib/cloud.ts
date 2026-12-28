/** Formatting for Codeqlick Cloud's console (architecture 4.13). Pure: server and client. */

import type { ProblemFieldError } from '@/lib/api/types';
import type { FormState } from '@/lib/forms';

const UNITS = ['B', 'KB', 'MB', 'GB'] as const;

/** 1536 → "1.5 KB" ("1,5 KB" in Spanish). */
export function formatBytes(bytes: number, locale: string): string {
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = unit === 0 || value >= 100 ? 0 : 1;
  const number = new Intl.NumberFormat(locale === 'es' ? 'es-ES' : 'en-GB', {
    maximumFractionDigits: digits,
  }).format(value);
  return `${number} ${UNITS[unit]}`;
}

/** The tone of a website-check score: 90 and over good, 50 and over to improve, else poor. */
export function scoreTone(score: number): 'success' | 'warning' | 'danger' {
  if (score >= 90) return 'success';
  if (score >= 50) return 'warning';
  return 'danger';
}

/** A date and time in Madrid, short: "12 nov 2026, 18:05". */
/** A build's number from the address: digits only (`3.0`, `1e1` and ` 3` are no build), or null. */
export function parseBuildNumber(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const number = Number(raw);
  return Number.isSafeInteger(number) && number >= 1 ? number : null;
}

export function formatWhen(iso: string, locale: string): string {
  return new Intl.DateTimeFormat(locale === 'es' ? 'es-ES' : 'en-GB', {
    timeZone: 'Europe/Madrid',
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(iso));
}

/**
 * Days left before a token expires, when that is within `windowDays` (default 7) and still in
 * the future: 0 means under 24 hours, 1..7 are the days left rounded up. null otherwise.
 */
export function expiringInDays(
  expiresAt: string | null,
  now: Date = new Date(),
  windowDays = 7,
): number | null {
  if (!expiresAt) return null;
  const left = new Date(expiresAt).getTime() - now.getTime();
  if (!Number.isFinite(left) || left <= 0) return null;
  const day = 24 * 60 * 60 * 1000;
  if (left < day) return 0;
  const days = Math.ceil(left / day);
  return days <= windowDays ? days : null;
}

/**
 * The teams a project can move to: the caller's other teams where they are an owner or an admin
 * (architecture 4.13, moving a project to another team), in the order given.
 */
export function transferTargets<T extends { slug: string; role: string }>(
  teams: readonly T[],
  current: string,
): T[] {
  return teams.filter(
    (team) => team.slug !== current && (team.role === 'OWNER' || team.role === 'ADMIN'),
  );
}

/** A project's or team's address part: lowercase letters, digits and single dashes. */
export function cloudSlug(text: string, max: number): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/, '');
}

// ── Password protection (architecture 4.13) ──────────────────────────────────────────────────

export const PROTECTION_MODES = ['OFF', 'PREVIEWS', 'ALL'] as const;
export type ProtectionMode = (typeof PROTECTION_MODES)[number];
export const PROTECTION_DAYS = [1, 7, 30] as const;
export type ProtectionDays = (typeof PROTECTION_DAYS)[number];

/** Which kind of address: a deployment's (`previews`), or production and custom domains. */
export type AddressKind = 'previews' | 'production';

/** The request header that lets automation through a protected address (architecture 4.13). */
export const BYPASS_HEADER = 'X-Codeqlick-Bypass';

/** The header line to send with the token: `X-Codeqlick-Bypass: <token>`. */
export function bypassHeaderLine(token: string): string {
  return `${BYPASS_HEADER}: ${token}`;
}

/** Whether the project's protection asks for the password on that kind of address. */
export function isProtected(mode: ProtectionMode, kind: AddressKind): boolean {
  return mode === 'ALL' || (mode === 'PREVIEWS' && kind === 'previews');
}

/** "https://site.codeqlick.app/" → "site.codeqlick.app" (the host the ticket names). */
export function addressHost(url: string): string {
  return url
    .replace(/^https?:\/\//i, '')
    .replace(/[/?#].*$/, '')
    .toLowerCase();
}

/** A hostname as the console's open route accepts it: lowercase labels, at most 253 characters. */
export function isAddressHost(host: string): boolean {
  return (
    host.length <= 253 && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)
  );
}

/**
 * Where the console links an address: the address itself when it's open, otherwise the console's
 * open route (`openPath`), which gets a ticket so team members skip the password.
 */
export function addressHref(
  mode: ProtectionMode,
  kind: AddressKind,
  url: string,
  openPath: string,
): string {
  if (!isProtected(mode, kind)) return url;
  return `${openPath}?host=${encodeURIComponent(addressHost(url))}`;
}

export type ProtectionInput = { mode: ProtectionMode; password?: string; days: ProtectionDays };

/**
 * The settings form as the API's PUT body. The password is write-only: empty keeps the current
 * one, but turning protection on without one already set needs it. It is ignored when turning off.
 */
export function protectionInput(
  form: { mode: string; password: string; days: string },
  hasPassword: boolean,
):
  | { ok: true; input: ProtectionInput }
  | { ok: false; field: 'mode' | 'password' | 'days'; reason: 'invalid' | 'required' } {
  const mode = PROTECTION_MODES.find((item) => item === form.mode);
  if (!mode) return { ok: false, field: 'mode', reason: 'invalid' };
  const days = PROTECTION_DAYS.find((item) => String(item) === form.days);
  if (!days) return { ok: false, field: 'days', reason: 'invalid' };
  if (mode === 'OFF') return { ok: true, input: { mode, days } };
  if (form.password === '') {
    return hasPassword
      ? { ok: true, input: { mode, days } }
      : { ok: false, field: 'password', reason: 'required' };
  }
  if (form.password.length < 8 || form.password.length > 128) {
    return { ok: false, field: 'password', reason: 'invalid' };
  }
  return { ok: true, input: { mode, password: form.password, days } };
}

/** A deploy hook's name is 1 to 60 characters once trimmed; returns the trimmed name or null. */
export function hookName(text: string): string | null {
  const name = text.trim();
  return name.length >= 1 && name.length <= 60 ? name : null;
}

/** A deploy hook's branch as the API accepts it: up to 200 of letters, digits, `_ . / -`. */
export function hookBranchValid(branch: string): boolean {
  return branch.length <= 200 && /^[\w./-]+$/.test(branch);
}

/** The non-default settings of a deployment's rules, to show next to the counts. */
export function ruleSettings(rules: {
  cleanUrls: boolean;
  trailingSlash: boolean | null;
}): Array<{ key: 'cleanUrls' | 'trailingSlash'; value: boolean }> {
  const out: Array<{ key: 'cleanUrls' | 'trailingSlash'; value: boolean }> = [];
  if (!rules.cleanUrls) out.push({ key: 'cleanUrls', value: false });
  if (rules.trailingSlash !== null) out.push({ key: 'trailingSlash', value: rules.trailingSlash });
  return out;
}

/** The parsed `codeqlick.json` as shown read-only in the console. */
export function configJson(config: unknown): string {
  return JSON.stringify(config, null, 2);
}

/** At this percent of a limit the console warns (the API's `CLOUD_USAGE_ALERT_PERCENT`). */
export const USAGE_WARNING_PERCENT = 80;

type UsageMeter = { key: string; used: number; limit: number; percent: number };

/** The limits a team is close to or has reached, or null when none is. */
export function usageWarnings<T extends UsageMeter>(
  meters: readonly T[],
): { level: 'warning' | 'error'; meters: T[] } | null {
  const hit = meters.filter((meter) => meter.percent >= USAGE_WARNING_PERCENT);
  if (hit.length === 0) return null;
  return { level: hit.some((meter) => meter.percent >= 100) ? 'error' : 'warning', meters: hit };
}

/** The Events page's filters (architecture 4.13, Exporting events); the API validates them. */
export type CloudEventFilters = { from?: string; to?: string; action?: string };

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Reads the filters from a page's or route's query: dates as `YYYY-MM-DD` (what a date input
 * sends; anything else is dropped), the action trimmed and lowercased. Empty values are left out.
 */
export function cloudEventFilters(
  query: Record<string, string | string[] | undefined>,
): CloudEventFilters {
  const first = (value: string | string[] | undefined) =>
    (Array.isArray(value) ? value[0] : value)?.trim() ?? '';
  const filters: CloudEventFilters = {};
  const from = first(query.from);
  const to = first(query.to);
  const action = first(query.action).toLowerCase().slice(0, 60);
  if (DAY.test(from)) filters.from = from;
  if (DAY.test(to)) filters.to = to;
  if (action) filters.action = action;
  return filters;
}

/** The filters as a query string ("?from=…&action=…"), or "" without any. */
export function cloudEventFiltersQuery(filters: CloudEventFilters): string {
  const params = new URLSearchParams();
  for (const key of ['from', 'to', 'action'] as const) {
    const value = filters[key];
    if (value) params.set(key, value);
  }
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

/** The most a `.env` import may send (`POST /cloud/projects/:id/env/import`, architecture 4.13). */
export const ENV_IMPORT_MAX_BYTES = 256 * 1024;

/** A line the API refused in a `.env` import. `line` is null when the API named none. */
export type EnvImportError = { line: number | null; key?: string; message: string };

/** The result of the console's "Import .env" form: the keys, or the lines refused. */
export type EnvImportState = FormState & {
  created?: string[];
  updated?: string[];
  skipped?: string[];
  lineErrors?: EnvImportError[];
};

/**
 * The line errors of a refused `.env` import, from the problem's `errors`
 * (`{ path: 'content', line, key?, message }`), in line order. Never holds a value.
 */
export function envImportErrors(errors: readonly ProblemFieldError[]): EnvImportError[] {
  const result: EnvImportError[] = [];
  for (const item of errors) {
    const line = typeof item.line === 'number' ? item.line : null;
    const error: EnvImportError = { line, message: item.message };
    if (item.key) error.key = item.key;
    result.push(error);
  }
  return result.sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
}

/** The "New token" form's choices, as `POST /cloud/tokens` takes them (architecture 4.13). */
export function cloudTokenOptions(form: { team: string; expiry: string; access: string }): {
  teamSlug: string | undefined;
  expiresInDays: 30 | 90 | 365 | null;
  readOnly: boolean;
} {
  const { expiry } = form;
  return {
    teamSlug: form.team || undefined,
    expiresInDays: expiry === '30' ? 30 : expiry === '365' ? 365 : expiry === 'never' ? null : 90,
    // Full unless read only was chosen: anything unexpected keeps the default.
    readOnly: form.access === 'readOnly',
  };
}

/** A deployment's id as the API gives it (a UUID); anything else in the address is a 404. */
export function isDeploymentId(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

/** Rows the Files tab shows at first, and how many more each "Show more" adds. */
export const FILE_ROWS_STEP = 500;

/**
 * The files whose path contains every word of `query` (split on spaces), ignoring case. An empty
 * query returns the same array, so a memoised list doesn't change.
 */
export function filterFiles<T extends { path: string }>(
  items: readonly T[],
  query: string,
): readonly T[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return items;
  return items.filter((item) => {
    const path = item.path.toLowerCase();
    return words.every((word) => path.includes(word));
  });
}

/** How a changed file's size moved: "+1.5 KB", "−512 B" (a true minus sign) or "±0 B". */
export function formatSizeChange(size: number, previousSize: number, locale: string): string {
  const delta = size - previousSize;
  const sign = delta > 0 ? '+' : delta < 0 ? '−' : '±';
  return `${sign}${formatBytes(Math.abs(delta), locale)}`;
}

/** A project's production lock after a rollback, as the API gives it (`CloudProject`). */
export type ProductionLockInfo = { at: string; by: { id: string; name: string } | null };

/**
 * The values of the "Production is locked" banner: the production deployment's short id (null
 * when there's none), since when, and who locked it (`who` is `former` when they left the team).
 */
export function productionLockValues(
  lock: ProductionLockInfo,
  productionShortId: string | null,
  locale: string,
): { id: string | null; since: string; who: 'person' | 'former'; name: string } {
  return {
    id: productionShortId,
    since: formatWhen(lock.at, locale),
    who: lock.by ? 'person' : 'former',
    name: lock.by?.name ?? '',
  };
}

export type MonitorKeywordMode = 'CONTAINS' | 'NOT_CONTAINS';

/**
 * An HTTP monitor's "text on the page" from its form (architecture 4.13): `null` when left empty
 * (no text check), the trimmed text when it has 1–100 characters on one line, else `undefined`.
 */
export function monitorKeyword(raw: string): string | null | undefined {
  const text = raw.trim();
  if (text === '') return null;
  return text.length <= 100 && !/[\r\n]/.test(text) ? text : undefined;
}

/** The form's "must contain" / "must not contain" choice; anything else is `CONTAINS`. */
export function monitorKeywordMode(raw: string): MonitorKeywordMode {
  return raw === 'NOT_CONTAINS' ? 'NOT_CONTAINS' : 'CONTAINS';
}

/**
 * The forms whose submissions a notification channel gets (decision 63), by name in the
 * channel's order, or null when it gets all of them (no form listed). A form that isn't in
 * `forms` (they couldn't be loaded) shows as "—".
 */
export function notifiedFormNames(
  formIds: string[],
  forms: { id: string; name: string }[],
): string[] | null {
  if (formIds.length === 0) return null;
  const names = new Map(forms.map((form) => [form.id, form.name]));
  return formIds.map((id) => names.get(id) ?? '—');
}

// ── Scheduled rebuilds (architecture 4.13 "Builds from Git", decision 65) ───────────────────

export const REBUILD_FREQUENCIES = ['off', 'hourly', 'daily', 'weekly'] as const;
export type RebuildFrequency = (typeof REBUILD_FREQUENCIES)[number];

/** Scheduled builds failing in a row that switch the schedule off. */
export const REBUILD_MAX_FAILURES = 5;

export type RebuildBody = {
  frequency: RebuildFrequency;
  minute?: number;
  hour?: number;
  weekday?: number;
};

export type RebuildFieldError = 'required' | 'range';

/** A whole number from a form field within [min, max]; 'empty', or null if it is not one. */
function wholeNumber(text: string | undefined, min: number, max: number): number | 'empty' | null {
  const trimmed = (text ?? '').trim();
  if (trimmed === '') return 'empty';
  if (!/^\d{1,2}$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return value >= min && value <= max ? value : null;
}

/**
 * The schedule form as the API's body, with only the fields its frequency uses; or the problem
 * with each field (`frequency`, `minute`, `hour`, `weekday`).
 */
export function parseRebuildForm(form: {
  frequency?: string;
  minute?: string;
  hour?: string;
  weekday?: string;
}):
  | { ok: true; body: RebuildBody }
  | { ok: false; errors: Partial<Record<keyof RebuildBody, RebuildFieldError>> } {
  const frequency = REBUILD_FREQUENCIES.find((value) => value === form.frequency);
  if (!frequency) return { ok: false, errors: { frequency: 'required' } };
  if (frequency === 'off') return { ok: true, body: { frequency } };
  const errors: Partial<Record<keyof RebuildBody, RebuildFieldError>> = {};
  const body: RebuildBody = { frequency };
  const fields: Array<['minute' | 'hour' | 'weekday', number, number]> = [['minute', 0, 59]];
  if (frequency !== 'hourly') fields.push(['hour', 0, 23]);
  if (frequency === 'weekly') fields.push(['weekday', 1, 7]);
  for (const [name, min, max] of fields) {
    const value = wholeNumber(form[name], min, max);
    if (value === 'empty') errors[name] = 'required';
    else if (value === null) errors[name] = 'range';
    else body[name] = value;
  }
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, body };
}

/** A weekday's name, 1 = Monday … 7 = Sunday: "Monday", "lunes". */
export function weekdayName(weekday: number, locale: string): string {
  // 1 January 2024 was a Monday.
  return new Intl.DateTimeFormat(locale === 'es' ? 'es-ES' : 'en-GB', {
    weekday: 'long',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(2024, 0, weekday)));
}

const pad = (value: number) => String(value).padStart(2, '0');

/**
 * What a schedule says, as a message key under `Cloud.git.rebuild.every` and its values (the
 * caller translates): daily at 06:30 → `{ key: 'daily', values: { time: '06:30', … } }`.
 * Null when it is off or incomplete.
 */
export function describeRebuild(
  rebuild: {
    frequency: string;
    minute: number | null;
    hour: number | null;
    weekday: number | null;
  },
  locale: string,
): {
  key: 'hourly' | 'daily' | 'weekly';
  values: { minute: string; time: string; weekday: string };
} | null {
  if (rebuild.minute === null) return null;
  const minute = pad(rebuild.minute);
  const time = rebuild.hour === null ? '' : `${pad(rebuild.hour)}:${minute}`;
  const weekday = rebuild.weekday === null ? '' : weekdayName(rebuild.weekday, locale);
  const values = { minute, time, weekday };
  if (rebuild.frequency === 'hourly') return { key: 'hourly', values };
  if (rebuild.frequency === 'daily' && time) return { key: 'daily', values };
  if (rebuild.frequency === 'weekly' && time && weekday) return { key: 'weekly', values };
  return null;
}

export const SPAM_REASONS = ['markup', 'links', 'field', 'page', 'repeat', 'manual'] as const;
export type SpamReason = (typeof SPAM_REASONS)[number];

/** The reason a submission was flagged, as a known key; anything unexpected reads as "manual". */
export function spamReasonKey(reason: string | null): SpamReason {
  return SPAM_REASONS.find((key) => key === reason) ?? 'manual';
}

/** The submissions view from `?view=`: the inbox unless it is exactly "spam". */
export function submissionsView(view: string | undefined): 'inbox' | 'spam' {
  return view === 'spam' ? 'spam' : 'inbox';
}

/** A monitor's slow-response threshold from a form: empty is off (`null`), else 500 to 14,000 ms. */
export function parseSlowMs(raw: string): { ok: true; value: number | null } | { ok: false } {
  const text = raw.trim();
  if (text === '') return { ok: true, value: null };
  const value = Number(text);
  if (!Number.isInteger(value) || value < 500 || value > 14000) return { ok: false };
  return { ok: true, value };
}

/**
 * Whether Git would take a name for a branch (`git check-ref-format`, simplified as the API does):
 * no whitespace or control characters, none of `~ ^ : ? * [ \`, no `..`, `//` or `@{`, no part
 * starting with `.` or ending with `.lock`, not starting with `-` or `/`, not ending with `/` or
 * `.`, at most 200 characters.
 */
export function isGitBranchName(name: string): boolean {
  if (name.length === 0 || name.length > 200 || name === '@') return false;
  if (/[\s\p{Cc}~^:?*\\]/u.test(name) || name.includes('[')) return false;
  if (name.includes('..') || name.includes('//') || name.includes('@{')) return false;
  if (name.startsWith('-') || name.startsWith('/') || name.endsWith('/') || name.endsWith('.')) {
    return false;
  }
  return name.split('/').every((part) => !part.startsWith('.') && !part.endsWith('.lock'));
}

// ── Object storage: public buckets and CORS (architecture 4.13 "Object storage", decision 111) ─

export const CORS_METHODS = ['GET', 'HEAD', 'PUT', 'POST', 'DELETE'] as const;
export type CorsMethod = (typeof CORS_METHODS)[number];

export type CorsRuleInput = {
  origins: string[];
  methods: CorsMethod[];
  headers?: string[];
  exposeHeaders?: string[];
  maxAge?: number;
};

export type CorsField = 'origins' | 'methods' | 'headers' | 'exposeHeaders' | 'maxAge';
export type CorsFieldError =
  | 'originsRequired'
  | 'originsTooMany'
  | 'originInvalid'
  | 'methodsRequired'
  | 'headersInvalid'
  | 'headersTooMany'
  | 'maxAgeRange';

const CORS_LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const CORS_ORIGIN = new RegExp(
  `^https?://(?:\\*\\.)?(?:${CORS_LABEL}\\.)*${CORS_LABEL}(?::\\d{1,5})?$`,
);
const CORS_HEADER = /^(?:\*|[A-Za-z0-9-]+)$/;

/** "a, b\nc" → ["a", "b", "c"]: trimmed, empty ones dropped, duplicates once. */
function splitList(text: string, separator: RegExp): string[] {
  return [
    ...new Set(
      text
        .split(separator)
        .map((part) => part.trim())
        .filter(Boolean),
    ),
  ];
}

/**
 * The Storage tab's CORS form as the API's rule: origins one per line (`*` or
 * `http(s)://host[:port]`, lowercased, 1–10), the ticked methods (1–5), headers and exposed
 * headers comma-separated (up to 20; empty: the API's defaults) and max age (0–86,400 s; empty:
 * the API's default).
 */
export function parseCorsForm(form: {
  origins: string;
  methods: readonly string[];
  headers: string;
  exposeHeaders: string;
  maxAge: string;
}):
  | { ok: true; value: CorsRuleInput }
  | { ok: false; errors: Partial<Record<CorsField, CorsFieldError>> } {
  const errors: Partial<Record<CorsField, CorsFieldError>> = {};
  const origins = splitList(form.origins.toLowerCase(), /[\n,]+/);
  if (origins.length === 0) errors.origins = 'originsRequired';
  else if (origins.length > 10) errors.origins = 'originsTooMany';
  else if (
    origins.some((origin) => origin !== '*' && (origin.length > 200 || !CORS_ORIGIN.test(origin)))
  ) {
    errors.origins = 'originInvalid';
  }
  const methods = CORS_METHODS.filter((method) => form.methods.includes(method));
  if (methods.length === 0) errors.methods = 'methodsRequired';
  const headerList = (text: string, field: 'headers' | 'exposeHeaders') => {
    const list = splitList(text, /,+/);
    if (list.length > 20) errors[field] = 'headersTooMany';
    else if (list.some((header) => header.length > 100 || !CORS_HEADER.test(header))) {
      errors[field] = 'headersInvalid';
    }
    return list;
  };
  const headers = headerList(form.headers, 'headers');
  const exposeHeaders = headerList(form.exposeHeaders, 'exposeHeaders');
  const rawAge = form.maxAge.trim();
  const maxAge = rawAge === '' ? undefined : Number(rawAge);
  if (maxAge !== undefined && (!Number.isInteger(maxAge) || maxAge < 0 || maxAge > 86_400)) {
    errors.maxAge = 'maxAgeRange';
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      origins,
      methods,
      ...(headers.length > 0 ? { headers } : {}),
      ...(exposeHeaders.length > 0 ? { exposeHeaders } : {}),
      ...(maxAge !== undefined ? { maxAge } : {}),
    },
  };
}

// ── Preview comments (architecture 4.13 "Preview comments", decision 111) ─────────────────

export const COMMENT_STATUSES = ['open', 'resolved', 'all'] as const;
export type CommentStatus = (typeof COMMENT_STATUSES)[number];

/** The Comments tab's `?status=`, open by default. */
export function commentStatus(raw: string | undefined): CommentStatus {
  return COMMENT_STATUSES.find((status) => status === raw) ?? 'open';
}

/** Narrower than 768 px: the comment was left on a phone-sized preview. */
export const MOBILE_VIEWPORT = 768;

/** The device a thread was pinned on, from the frame's width; null when it wasn't sent. */
export function viewportHint(width: number | null): 'desktop' | 'mobile' | null {
  if (width === null) return null;
  return width < MOBILE_VIEWPORT ? 'mobile' : 'desktop';
}

/** Its author or a team admin (ADMIN or OWNER) deletes a comment. */
export function canDeleteComment(
  authorId: string | null,
  meId: string | null,
  admin: boolean,
): boolean {
  return admin || (authorId !== null && authorId === meId);
}

/** A page path the comments page takes: same-host, one leading `/`, at most 1,000 characters. */
export function isCommentPath(path: string): boolean {
  return (
    path.length <= 1000 && path.startsWith('/') && !path.startsWith('//') && !/[\s\\]/.test(path)
  );
}

/** The body with `@Name` added once (the mention picker), after a space. */
export function withMention(body: string, name: string): string {
  const tag = `@${name}`;
  if (body.includes(tag)) return body;
  if (body === '' || /\s$/.test(body)) return `${body}${tag} `;
  return `${body} ${tag} `;
}
