import 'server-only';
import { cache } from 'react';
import { clientHeaders } from '@/lib/auth/refresh';
import { type CloudEventFilters, type CorsRuleInput, cloudEventFiltersQuery } from '@/lib/cloud';
import { env } from '@/lib/env';
import { apiFetch, visitorHeaders } from './client';
import type { SecurityCheckReport } from './security-checks';
import { authHeader } from './projects';
import type { Paginated } from './types';

/** The platform (architecture 4.13). Shapes mirror the API's cloud module. */

export type CloudRole = 'OWNER' | 'ADMIN' | 'MEMBER';

export type CloudTeam = {
  id: string;
  slug: string;
  name: string;
  plan: 'FREE' | 'PRO';
  role: CloudRole;
  /** Every member must have two-step verification (architecture 4.13). */
  requireTwoFactor: boolean;
  /** It is required and this account has none: the team's routes answer 403. */
  twoFactorBlocked: boolean;
  createdAt: string;
};

export type CloudTeamSummary = Omit<CloudTeam, 'createdAt'>;

export type CloudMe = {
  user: { id: string; name: string; email: string };
  via: 'session' | 'token';
  teams: CloudTeamSummary[];
  termsVersion: string;
  /** False while any of my teams has older Cloud terms: the console asks first (decision 105). */
  termsAccepted: boolean;
};

export type CloudLimits = {
  teamsOwned: number;
  teamsJoined: number;
  projectsPerTeam: number;
  storageBytesPerTeam: number;
  deploymentBytes: number;
  deploymentFiles: number;
  uploadBytes: number;
  deploymentsPerHour: number;
  domainsPerProject: number;
  membersPerTeam: number;
  tokensPerPerson: number;
  /** Domains a team can monitor (decision 147). */
  surfaceDomains: number;
};

export type CloudUsageMeterKey =
  'builds' | 'formSubmissions' | 'analyticsEvents' | 'storage' | 'deploymentsPerHour';

/** One limit of the plan; `percent` is `floor(used / limit × 100)` and can pass 100. */
export type CloudUsageMeter = {
  key: CloudUsageMeterKey;
  used: number;
  limit: number;
  percent: number;
};

export type CloudUsage = {
  plan: 'FREE' | 'PRO';
  limits: CloudLimits;
  projects: number;
  storageBytes: number;
  deploymentsLastHour: number;
  members: number;
  /** Domains with the Surface monitor on. */
  surfaceDomains: number;
  /** Missing from an API older than the usage alerts. */
  meters?: CloudUsageMeter[];
};

export type CloudDeployment = {
  id: string;
  shortId: string;
  url: string;
  /** The branch's fixed address, when this is that branch's newest preview. */
  branchUrl: string | null;
  target: 'preview' | 'production';
  isProduction: boolean;
  message: string | null;
  commit: string | null;
  branch: string | null;
  sizeBytes: number;
  fileCount: number;
  /** Null when the deployment has no `codeqlick.json` rules (architecture 4.13). */
  rules: CloudRulesSummary | null;
  createdBy: { id: string; name: string } | null;
  viaToken: string | null;
  /** When it was kept from the automatic cleanup; null when it isn't kept. */
  keptAt: string | null;
  createdAt: string;
};

/** `codeqlick.json` without the CLI's link keys (team, project, dir) and `$schema`. */
export type CloudConfig = {
  cleanUrls?: boolean;
  trailingSlash?: boolean;
  redirects?: Array<{ source: string; destination: string; status?: 301 | 302 | 307 | 308 }>;
  rewrites?: Array<{ source: string; destination: string }>;
  headers?: Array<{ source: string; headers: Record<string, string> }>;
};

export type CloudRulesSummary = {
  redirects: number;
  rewrites: number;
  /** Header rules, not headers. */
  headers: number;
  cleanUrls: boolean;
  trailingSlash: boolean | null;
  /** Only in the single-deployment read. */
  config?: CloudConfig;
};

export type CloudDomainState = 'PENDING' | 'VERIFIED' | 'LIVE' | 'ERROR';

export type CloudProject = {
  id: string;
  slug: string;
  name: string;
  team: { slug: string; name: string };
  url: string;
  production: CloudDeployment | null;
  domains: Array<{ name: string; state: CloudDomainState }>;
  suspended: { at: string; reason: string } | null;
  protection: CloudProtectionMode;
  /**
   * Set when a rollback locked production (architecture 4.13): production builds from Git deploy
   * as previews until someone publishes or unlocks. `by` is null when that person left the team.
   */
  productionLock: { at: string; by: { id: string; name: string } | null } | null;
  /** Scheduled rebuilds of the production branch. */
  rebuild: CloudRebuild;
  /** The weekly website check of production (decision 81). */
  productionChecks: boolean;
  createdAt: string;
};

export type CloudProtectionMode = 'OFF' | 'PREVIEWS' | 'ALL';
export type CloudProtectionDays = 1 | 7 | 30;

/** A project's password protection (architecture 4.13, Password protection). */
export type CloudProtection = {
  mode: CloudProtectionMode;
  days: CloudProtectionDays;
  /** Never the password or its hash. */
  hasPassword: boolean;
  updatedAt: string | null;
  /** The automation bypass token's state; never the token or its hash. Null when none is set. */
  bypass: CloudProtectionBypass | null;
};

/** The state of a project's bypass token for automation (architecture 4.13). */
export type CloudProtectionBypass = {
  prefix: string;
  createdAt: string;
  createdBy: { id: string; name: string } | null;
  lastUsedAt: string | null;
};

/** What creating a bypass token answers: the token itself, only this once. */
export type CloudProtectionBypassCreated = {
  token: string;
  prefix: string;
  createdAt: string;
};

export type CloudRebuildFrequency = 'off' | 'hourly' | 'daily' | 'weekly';

/** A project's scheduled rebuilds, in Madrid time (`weekday` 1–7, Monday first). */
export type CloudRebuild = {
  frequency: CloudRebuildFrequency;
  minute: number | null;
  hour: number | null;
  weekday: number | null;
  nextAt: string | null;
  failures: number;
};

export type CloudDomain = {
  id: string;
  name: string;
  state: CloudDomainState;
  dns: Array<{ type: 'TXT' | 'A' | 'CNAME'; name: string; value: string; ok: boolean }>;
  verifiedAt: string | null;
  checkedAt: string | null;
  lastError: string | null;
  /** The Surface monitor (decision 147); `surfaceNextAt` is null while it is off. */
  surfaceMonitor: boolean;
  surfaceNextAt: string | null;
  surfaceLast: SurfaceScanSummary | null;
};

export type SurfaceScanError = 'not_found' | 'timeout' | 'error';

export type SurfaceScanSummary = {
  id: string;
  status: 'DONE' | 'FAILED';
  error: SurfaceScanError | null;
  score: number | null;
  grade: string | null;
  /** Changes against the previous successful scan; 0 for a failed one. */
  changes: number;
  createdAt: string;
};

/** Ids and values only: the console writes the text in the reader's language. */
export type SurfaceChange =
  | { kind: 'check'; id: string; from: 'pass' | 'warn'; to: 'warn' | 'fail' }
  | { kind: 'cert_expiry'; threshold: 30 | 14 | 7; days: number }
  | { kind: 'cert_issuer'; from: string; to: string }
  | {
      kind: 'records';
      record: 'mx' | 'spf' | 'dmarc' | 'caa' | 'mta-sts' | 'ns' | 'dnssec';
      added: string[];
      removed: string[];
      /** Values left out after the first 10. */
      more?: number;
    }
  | { kind: 'libs'; added: string[]; more?: number }
  | { kind: 'subdomains'; added: string[]; more?: number }
  | { kind: 'blocklisted'; resolver: SurfaceResolver }
  /** Phrase ids new on the homepage. */
  | { kind: 'defacement'; signatures: SurfaceSignature[] }
  | { kind: 'title'; from: string; to: string }
  /** Hosts of new external scripts on the homepage; at most 10 listed. */
  | { kind: 'scripts'; added: string[]; more?: number };

export type SurfaceResolver = 'cloudflare' | 'quad9';
export type SurfaceSignature = 'hacked-by' | 'h4cked' | 'defaced-by' | 'greetz' | 'cyber-army';

/** What each threat-filtering resolver said; null when it could not be asked. */
export type SurfaceBlocklists = Record<SurfaceResolver, 'listed' | 'clear' | null>;

/** The homepage the scan downloaded (the stored page also keeps every script host seen; the API never sends it). */
export type SurfacePage = {
  status: number;
  title: string | null;
  signatures: string[];
  /** Hosts of scripts loaded from other domains. */
  scripts: string[];
};

/** The scan view's certificate-log names (the stored snapshot also keeps every name seen; the API never sends it). */
export type SurfaceCt = {
  /** Names found in this scan; null when they were not read. */
  names: string[] | null;
  error?: 'unavailable' | 'too_many';
};

export type SurfaceScan = {
  id: string;
  domain: { id: string; name: string };
  project: { slug: string; name: string };
  status: 'DONE' | 'FAILED';
  error: SurfaceScanError | null;
  /** The reason of a failed scan, in the requested language. */
  failure: string | null;
  score: number | null;
  grade: string | null;
  groups: SecurityCheckReport['groups'];
  snapshot: {
    dns: {
      mx: string[] | null;
      spf: string[] | null;
      dmarc: string[] | null;
      caa: string[] | null;
      mtaSts: string[] | null;
      ns: string[] | null;
      dnssec: 'signed' | 'unsigned' | null;
    };
    cert: { issuer: string | null; expires: string | null; days: number | null };
    /** Subdomains in Certificate Transparency logs; absent in scans from before they were read. */
    ct?: SurfaceCt;
    /** Absent in scans from before part 3. */
    blocklists?: SurfaceBlocklists;
    /** The homepage; null (or absent) when it was not read. */
    page?: SurfacePage | null;
  } | null;
  changes: SurfaceChange[];
  /** Null: this scan is the baseline. */
  previous: { id: string; grade: string | null; score: number | null; createdAt: string } | null;
  createdAt: string;
};

export type CloudSurface = {
  domain: { id: string; name: string };
  enabled: boolean;
  nextAt: string | null;
  last: SurfaceScanSummary | null;
  /** The newest 30, newest first. */
  scans: SurfaceScanSummary[];
};

/** The optional Cloud emails of "Email settings" a member can turn off. */
export type CloudEmailKind =
  | 'cloudUsage'
  | 'cloudProductionChecks'
  | 'cloudSurface'
  | 'cloudMentions'
  | 'cloudMonitors'
  | 'cloudBuilds'
  | 'cloudForms';

export type CloudMembers = {
  items: Array<{
    userId: string;
    name: string;
    email: string;
    role: CloudRole;
    joinedAt: string;
    twoFactor: boolean;
    /** The Cloud email kinds the member turned off (ADMIN and OWNER callers only; decision 152). */
    emailOff?: CloudEmailKind[];
  }>;
  invites: Array<{ id: string; email: string; role: CloudRole; expiresAt: string }>;
};

export type CloudEvent = {
  id: string;
  action: string;
  actor: { id: string | null; name: string };
  token: string | null;
  targetLabel: string | null;
  details: unknown;
  ip: string | null;
  createdAt: string;
};

export type CloudToken = {
  id: string;
  name: string;
  prefix: string;
  team: { slug: string; name: string } | null;
  /** Read-only tokens may only call GET, HEAD and OPTIONS (architecture 4.13). */
  readOnly: boolean;
  expiresAt: string | null;
  lastUsedAt: string | null;
  lastUsedIp: string | null;
  createdAt: string;
};

export type CloudInvite = {
  team: { name: string; slug: string; requireTwoFactor: boolean };
  role: CloudRole;
  invitedBy: string | null;
  email: string;
  expiresAt: string;
  emailMatches: boolean;
};

export type CloudDevice = {
  userCode: string;
  clientName: string;
  createdAt: string;
  expiresAt: string;
  status: 'pending' | 'approved' | 'denied';
};

export type CloudReportReason =
  'PHISHING' | 'MALWARE' | 'ILLEGAL' | 'COPYRIGHT' | 'SEXUAL' | 'SPAM' | 'OTHER';

const auth = { auth: 'required' } as const;
const write = { auth: 'required', forwardClientIp: true } as const;

export const getCloudMe = () => apiFetch<CloudMe>('/cloud/me', auth);

export const createCloudTeam = (input: {
  name: string;
  slug: string;
  acceptTerms: true;
  termsVersion: string;
}) => apiFetch<CloudTeam>('/cloud/teams', { ...write, method: 'POST', body: input });

export const getCloudTeam = (team: string) =>
  apiFetch<CloudTeam>(`/cloud/teams/${encodeURIComponent(team)}`, auth);

export const renameCloudTeam = (team: string, name: string) =>
  apiFetch<CloudTeam>(`/cloud/teams/${encodeURIComponent(team)}`, {
    ...write,
    method: 'PATCH',
    body: { name },
  });

/** Owners only; turning it on needs two-step verification on the owner's own account (409). */
export const setCloudTeamTwoFactor = (team: string, requireTwoFactor: boolean) =>
  apiFetch<CloudTeam>(`/cloud/teams/${encodeURIComponent(team)}`, {
    ...write,
    method: 'PATCH',
    body: { requireTwoFactor },
  });

export const deleteCloudTeam = (team: string) =>
  apiFetch<void>(`/cloud/teams/${encodeURIComponent(team)}`, { ...write, method: 'DELETE' });

/** Cached per request: the team layout and its page share one fetch. */
export const getCloudUsage = cache((team: string) =>
  apiFetch<CloudUsage>(`/cloud/teams/${encodeURIComponent(team)}/usage`, auth),
);

export type { CloudEventFilters };

export const listCloudEvents = (team: string, page = 1, filters: CloudEventFilters = {}) =>
  apiFetch<Paginated<CloudEvent>>(`/cloud/teams/${encodeURIComponent(team)}/events`, {
    ...auth,
    query: { page, pageSize: 30, from: filters.from, to: filters.to, action: filters.action },
  });

/**
 * The API's response for a team's events as CSV (ADMIN), raw so the route handler can stream it
 * (apiFetch reads whole bodies). `incoming` are the visitor's request headers: their IP goes on,
 * as the API allows 10 exports an hour per IP. Undefined without a session.
 */
export async function exportCloudEvents(
  team: string,
  filters: CloudEventFilters,
  incoming: Headers,
): Promise<Response | undefined> {
  const authorization = await authHeader();
  if (!authorization) return undefined;
  const path = `/cloud/teams/${encodeURIComponent(team)}/events.csv`;
  return fetch(`${env.API_URL}${path}${cloudEventFiltersQuery(filters)}`, {
    headers: { ...clientHeaders(incoming), Authorization: authorization },
    cache: 'no-store',
    // A year of a busy team's events streams for a while.
    signal: AbortSignal.timeout(5 * 60_000),
  });
}

export const listCloudMembers = (team: string) =>
  apiFetch<CloudMembers>(`/cloud/teams/${encodeURIComponent(team)}/members`, auth);

export const inviteCloudMember = (
  team: string,
  input: { email: string; role: 'ADMIN' | 'MEMBER'; locale: 'en' | 'es' },
) =>
  apiFetch<unknown>(`/cloud/teams/${encodeURIComponent(team)}/invites`, {
    ...write,
    method: 'POST',
    body: input,
  });

export const revokeCloudInvite = (team: string, id: string) =>
  apiFetch<void>(`/cloud/teams/${encodeURIComponent(team)}/invites/${id}`, {
    ...write,
    method: 'DELETE',
  });

export const setCloudMemberRole = (team: string, userId: string, role: CloudRole) =>
  apiFetch<void>(`/cloud/teams/${encodeURIComponent(team)}/members/${userId}`, {
    ...write,
    method: 'PATCH',
    body: { role },
  });

export const removeCloudMember = (team: string, userId: string) =>
  apiFetch<void>(`/cloud/teams/${encodeURIComponent(team)}/members/${userId}`, {
    ...write,
    method: 'DELETE',
  });

export const getCloudInvite = (token: string) =>
  apiFetch<CloudInvite>(`/cloud/invites/${encodeURIComponent(token)}`, auth);

export const acceptCloudInvite = (token: string, termsVersion: string) =>
  apiFetch<{ team: { slug: string; name: string } }>(
    `/cloud/invites/${encodeURIComponent(token)}/accept`,
    { ...write, method: 'POST', body: { acceptTerms: true, termsVersion } },
  );

export const listCloudProjects = (team: string) =>
  apiFetch<{ items: CloudProject[] }>(`/cloud/teams/${encodeURIComponent(team)}/projects`, auth);

export const createCloudProject = (team: string, input: { name: string; slug: string }) =>
  apiFetch<CloudProject>(`/cloud/teams/${encodeURIComponent(team)}/projects`, {
    ...write,
    method: 'POST',
    body: input,
  });

export const renameCloudProject = (id: string, name: string) =>
  apiFetch<CloudProject>(`/cloud/projects/${id}`, { ...write, method: 'PATCH', body: { name } });

export const deleteCloudProject = (id: string) =>
  apiFetch<void>(`/cloud/projects/${id}`, { ...write, method: 'DELETE' });

/** What happened to the Git link when a project moved: kept, dropped, or there was none. */
export type CloudTransferGit = 'kept' | 'dropped' | 'none';

export type CloudTransfer = CloudProject & { git: CloudTransferGit };

/** Moves a project to another team (session only; owner here, owner or admin there). */
export const transferCloudProject = (id: string, team: string) =>
  apiFetch<CloudTransfer>(`/cloud/projects/${id}/transfer`, {
    ...write,
    method: 'POST',
    body: { team },
  });

export const listCloudDeployments = (id: string, page = 1) =>
  apiFetch<Paginated<CloudDeployment>>(`/cloud/projects/${id}/deployments`, {
    ...auth,
    query: { page, pageSize: 20 },
  });

export const getCloudDeployment = (id: string, deploymentId: string) =>
  apiFetch<CloudDeployment>(
    `/cloud/projects/${id}/deployments/${encodeURIComponent(deploymentId)}`,
    auth,
  );

/** A file of a deployment: its path relative to the deployment's folder and its size in bytes. */
export type CloudDeploymentFile = { path: string; size: number };

export type CloudDeploymentFiles = {
  /** Sorted by path (byte order), at most 10,000. */
  items: CloudDeploymentFile[];
  count: number;
  totalBytes: number;
};

export type CloudDeploymentComparison = {
  deploymentId: string;
  withId: string;
  /** In this deployment, not in the other one. */
  added: CloudDeploymentFile[];
  /** In the other deployment only. */
  removed: CloudDeploymentFile[];
  /** In both, with a different size or SHA-256. */
  changed: Array<CloudDeploymentFile & { previousSize: number }>;
  unchanged: number;
  totalBytes: number;
  withTotalBytes: number;
};

/** `404` unknown deployment or its files are gone. */
export const listCloudDeploymentFiles = (id: string, deploymentId: string) =>
  apiFetch<CloudDeploymentFiles>(
    `/cloud/projects/${id}/deployments/${encodeURIComponent(deploymentId)}/files`,
    auth,
  );

/** `with` is `production` or another kept deployment's id. `409` no production, `404` gone. */
export const compareCloudDeployment = (id: string, deploymentId: string, withId = 'production') =>
  apiFetch<CloudDeploymentComparison>(
    `/cloud/projects/${id}/deployments/${encodeURIComponent(deploymentId)}/compare`,
    { ...auth, query: { with: withId } },
  );

export const promoteCloudDeployment = (id: string, deploymentId: string) =>
  apiFetch<CloudProject>(`/cloud/projects/${id}/deployments/${deploymentId}/promote`, {
    ...write,
    method: 'POST',
  });

/** Unlocks production after a rollback without publishing anything (ADMIN). `403` member. */
export const unlockCloudProduction = (id: string) =>
  apiFetch<CloudProject>(`/cloud/projects/${id}/production/unlock`, { ...write, method: 'POST' });

export const keepCloudDeployment = (id: string, deploymentId: string) =>
  apiFetch<CloudDeployment>(`/cloud/projects/${id}/deployments/${deploymentId}/keep`, {
    ...write,
    method: 'POST',
  });

export const unkeepCloudDeployment = (id: string, deploymentId: string) =>
  apiFetch<CloudDeployment>(`/cloud/projects/${id}/deployments/${deploymentId}/keep`, {
    ...write,
    method: 'DELETE',
  });

export const deleteCloudDeployment = (id: string, deploymentId: string) =>
  apiFetch<void>(`/cloud/projects/${id}/deployments/${deploymentId}`, {
    ...write,
    method: 'DELETE',
  });

/**
 * The API's response for a deployment's files as `tar.gz` (architecture 4.13, Download), unread so
 * the caller can stream its body. `undefined` without a session.
 */
export async function downloadCloudDeployment(
  id: string,
  deploymentId: string,
): Promise<Response | undefined> {
  const authorization = await authHeader();
  if (!authorization) return undefined;
  return fetch(
    `${env.API_URL}/cloud/projects/${encodeURIComponent(id)}/deployments/${encodeURIComponent(deploymentId)}/archive`,
    { headers: { ...(await visitorHeaders()), Authorization: authorization }, cache: 'no-store' },
  );
}

/**
 * The API's response for a build's whole log as a plain-text download (architecture 4.13), unread
 * so the caller can stream its body. `undefined` without a session.
 */
export async function downloadCloudBuildLog(
  id: string,
  number: number,
): Promise<Response | undefined> {
  const authorization = await authHeader();
  if (!authorization) return undefined;
  return fetch(
    `${env.API_URL}/cloud/projects/${encodeURIComponent(id)}/builds/${encodeURIComponent(String(number))}/log`,
    { headers: { ...(await visitorHeaders()), Authorization: authorization }, cache: 'no-store' },
  );
}

export const listCloudDomains = (id: string) =>
  apiFetch<{ items: CloudDomain[] }>(`/cloud/projects/${id}/domains`, auth);

export const addCloudDomain = (id: string, name: string) =>
  apiFetch<CloudDomain>(`/cloud/projects/${id}/domains`, {
    ...write,
    method: 'POST',
    body: { name },
  });

export const checkCloudDomain = (id: string, domainId: string) =>
  apiFetch<CloudDomain>(`/cloud/projects/${id}/domains/${domainId}/check`, {
    ...write,
    method: 'POST',
  });

export const setCloudSurfaceMonitor = (id: string, domainId: string, surfaceMonitor: boolean) =>
  apiFetch<CloudDomain>(`/cloud/projects/${id}/domains/${domainId}`, {
    ...write,
    method: 'PATCH',
    body: { surfaceMonitor },
  });

export const getCloudSurface = (id: string, domainId: string) =>
  apiFetch<CloudSurface>(`/cloud/projects/${id}/domains/${domainId}/surface`, auth);

export const getCloudSurfaceScan = (id: string, locale: 'en' | 'es') =>
  apiFetch<SurfaceScan>(`/cloud/surface-scans/${id}`, { ...auth, query: { locale } });

export const removeCloudDomain = (id: string, domainId: string) =>
  apiFetch<void>(`/cloud/projects/${id}/domains/${domainId}`, { ...write, method: 'DELETE' });

export const getCloudProtection = (id: string) =>
  apiFetch<CloudProtection>(`/cloud/projects/${id}/protection`, auth);

export const setCloudProtection = (
  id: string,
  input: { mode: CloudProtectionMode; password?: string; days?: CloudProtectionDays },
) =>
  apiFetch<CloudProtection>(`/cloud/projects/${id}/protection`, {
    ...write,
    method: 'PUT',
    body: input,
  });

export const createCloudProtectionBypass = (id: string) =>
  apiFetch<CloudProtectionBypassCreated>(`/cloud/projects/${id}/protection/bypass`, {
    ...write,
    method: 'POST',
  });

export const revokeCloudProtectionBypass = (id: string) =>
  apiFetch<void>(`/cloud/projects/${id}/protection/bypass`, { ...write, method: 'DELETE' });

/** A one-use link (60 s) that lets a team member into a protected address; plain when it isn't. */
export const getCloudProtectionTicket = (id: string, host: string) =>
  apiFetch<{ url: string; expiresIn: number }>(`/cloud/projects/${id}/protection/ticket`, {
    ...auth,
    query: { host },
  });

export const listCloudTokens = () => apiFetch<{ items: CloudToken[] }>('/cloud/tokens', auth);

export const createCloudToken = (input: {
  name: string;
  teamSlug?: string;
  expiresInDays: 30 | 90 | 365 | null;
  readOnly?: boolean;
}) =>
  apiFetch<{ token: string; item: CloudToken }>('/cloud/tokens', {
    ...write,
    method: 'POST',
    body: input,
  });

export const revokeCloudToken = (id: string) =>
  apiFetch<void>(`/cloud/tokens/${id}`, { ...write, method: 'DELETE' });

export const getCloudDevice = (userCode: string) =>
  apiFetch<CloudDevice>(`/cloud/cli/device/${encodeURIComponent(userCode)}`, auth);

export const decideCloudDevice = (userCode: string, approve: boolean) =>
  apiFetch<void>(`/cloud/cli/device/${encodeURIComponent(userCode)}`, {
    ...write,
    method: 'POST',
    body: { approve },
  });

export const reportCloudPage = (input: {
  url: string;
  reason: CloudReportReason;
  details: string;
  email: string;
  website?: string;
}) =>
  apiFetch<void>('/cloud/reports', {
    method: 'POST',
    body: input,
    forwardClientIp: true,
  });

// ── Admin ───────────────────────────────────────────────────────────────────────────────────

export type AdminCloudProject = {
  id: string;
  slug: string;
  name: string;
  team: { slug: string; name: string };
  url: string;
  storageBytes: number;
  deployments: number;
  domains: number;
  suspendedAt: string | null;
  suspendedReason: string | null;
  createdAt: string;
};

export type AdminCloudTeam = {
  id: string;
  slug: string;
  name: string;
  plan: 'FREE' | 'PRO';
  owners: Array<{ id: string; name: string; email: string }>;
  members: number;
  projects: number;
  storageBytes: number;
  createdAt: string;
};

export type AdminCloudReport = {
  id: string;
  url: string;
  reason: CloudReportReason;
  details: string;
  email: string;
  status: 'OPEN' | 'CLOSED';
  note: string | null;
  project: { id: string; slug: string; name: string; suspended: boolean } | null;
  createdAt: string;
  closedAt: string | null;
};

export const adminCloudProjects = (query: { q?: string; suspended?: boolean; page?: number }) =>
  apiFetch<Paginated<AdminCloudProject>>('/admin/cloud/projects', {
    ...auth,
    query: { q: query.q, suspended: query.suspended, page: query.page, pageSize: 30 },
  });

export const adminCloudTeams = (query: { q?: string; page?: number }) =>
  apiFetch<Paginated<AdminCloudTeam>>('/admin/cloud/teams', {
    ...auth,
    query: { q: query.q, page: query.page, pageSize: 30 },
  });

export const adminCloudReports = (status: 'OPEN' | 'CLOSED', page = 1) =>
  apiFetch<Paginated<AdminCloudReport>>('/admin/cloud/reports', {
    ...auth,
    query: { status, page, pageSize: 30 },
  });

export const suspendCloudProject = (id: string, reason: string) =>
  apiFetch<void>(`/admin/cloud/projects/${id}/suspend`, {
    ...write,
    method: 'POST',
    body: { reason },
  });

export const unsuspendCloudProject = (id: string) =>
  apiFetch<void>(`/admin/cloud/projects/${id}/suspension`, { ...write, method: 'DELETE' });

export const closeCloudReport = (id: string, note?: string) =>
  apiFetch<void>(`/admin/cloud/reports/${id}/close`, {
    ...write,
    method: 'POST',
    body: note ? { note } : {},
  });

// ── Forms (phase 1b) ────────────────────────────────────────────────────────────────────────

export type CloudForm = {
  id: string;
  name: string;
  key: string;
  endpoint: string;
  enabled: boolean;
  notify: boolean;
  recipientIds: string[];
  /** Local spam rules on (decision 66). */
  spamFilter: boolean;
  /** Non-spam submissions. */
  submissions: number;
  /** Spam kept (30 days). */
  spam: number;
  createdAt: string;
};

export type CloudSubmission = {
  id: string;
  data: Record<string, string>;
  email: string | null;
  page: string | null;
  spam: boolean;
  /** markup, links, field, page, repeat or manual; null when it isn't spam. */
  spamReason: string | null;
  createdAt: string;
};

export const listCloudForms = (projectId: string) =>
  apiFetch<{ items: CloudForm[] }>(`/cloud/projects/${projectId}/forms`, auth);

export const createCloudForm = (
  projectId: string,
  input: { name: string; notify: boolean; recipientIds: string[]; spamFilter?: boolean },
) =>
  apiFetch<CloudForm>(`/cloud/projects/${projectId}/forms`, {
    ...write,
    method: 'POST',
    body: input,
  });

export const updateCloudForm = (
  projectId: string,
  formId: string,
  input: Partial<{
    name: string;
    enabled: boolean;
    notify: boolean;
    recipientIds: string[];
    spamFilter: boolean;
  }>,
) =>
  apiFetch<CloudForm>(`/cloud/projects/${projectId}/forms/${formId}`, {
    ...write,
    method: 'PATCH',
    body: input,
  });

export const replaceCloudFormKey = (projectId: string, formId: string) =>
  apiFetch<CloudForm>(`/cloud/projects/${projectId}/forms/${formId}/key`, {
    ...write,
    method: 'POST',
  });

export const deleteCloudForm = (projectId: string, formId: string) =>
  apiFetch<void>(`/cloud/projects/${projectId}/forms/${formId}`, { ...write, method: 'DELETE' });

export type CloudNotifyKind = 'EMAIL' | 'SLACK' | 'DISCORD' | 'WEBHOOK';

/**
 * A notification channel (architecture 4.13, decisions 43 and 63); its URL is never returned.
 * Slack, Discord and webhooks can also get form submissions (`formIds` empty: all forms).
 */
export type CloudNotifyChannel = {
  id: string;
  name: string;
  kind: CloudNotifyKind;
  enabled: boolean;
  hint: string | null;
  recipientIds: string[];
  buildFailed: boolean;
  buildSucceeded: boolean;
  previews: boolean;
  formSubmitted: boolean;
  formIds: string[];
  /** Also the alerts of the project's monitors (Slack, Discord and webhook only, decision 64). */
  monitorAlerts: boolean;
  locale: 'en' | 'es';
  failures: number;
  lastSentAt: string | null;
  lastOk: boolean | null;
  lastError: string | null;
  createdAt: string;
};

type NotifyEvents = {
  buildFailed: boolean;
  buildSucceeded: boolean;
  previews: boolean;
  /** Slack, Discord and webhooks only: the API refuses them on email channels (400). */
  formSubmitted?: boolean;
  formIds?: string[];
  monitorAlerts?: boolean;
  locale: 'en' | 'es';
};

export const listCloudNotifications = (projectId: string) =>
  apiFetch<{ items: CloudNotifyChannel[] }>(`/cloud/projects/${projectId}/notifications`, auth);

export const createCloudNotification = (
  projectId: string,
  input: NotifyEvents & { name: string } & (
      | { kind: 'EMAIL'; recipientIds: string[] }
      | { kind: 'SLACK' | 'DISCORD' | 'WEBHOOK'; url: string }
    ),
) =>
  apiFetch<CloudNotifyChannel & { secret?: string }>(`/cloud/projects/${projectId}/notifications`, {
    ...write,
    method: 'POST',
    body: input,
  });

export const updateCloudNotification = (
  projectId: string,
  channelId: string,
  input: Partial<
    NotifyEvents & { name: string; enabled: boolean; url: string; recipientIds: string[] }
  >,
) =>
  apiFetch<CloudNotifyChannel>(`/cloud/projects/${projectId}/notifications/${channelId}`, {
    ...write,
    method: 'PATCH',
    body: input,
  });

export const deleteCloudNotification = (projectId: string, channelId: string) =>
  apiFetch<void>(`/cloud/projects/${projectId}/notifications/${channelId}`, {
    ...write,
    method: 'DELETE',
  });

/** "Send a test": a sample build, or a sample form submission (`event: 'form'`). */
export const testCloudNotification = (
  projectId: string,
  channelId: string,
  event: 'build' | 'form' = 'build',
) =>
  apiFetch<{ ok: boolean; error: string | null }>(
    `/cloud/projects/${projectId}/notifications/${channelId}/test`,
    { ...write, method: 'POST', body: { event } },
  );

export const listCloudSubmissions = (
  projectId: string,
  formId: string,
  q: string | undefined,
  page = 1,
  spam = false,
) =>
  apiFetch<Paginated<CloudSubmission>>(`/cloud/projects/${projectId}/forms/${formId}/submissions`, {
    ...auth,
    query: { q, page, pageSize: 20, spam: spam ? 'true' : undefined },
  });

export const exportCloudSubmissions = (projectId: string, formId: string) =>
  apiFetch<string>(`/cloud/projects/${projectId}/forms/${formId}/submissions.csv`, {
    ...auth,
    responseType: 'text',
  });

export const deleteCloudSubmission = (projectId: string, formId: string, submissionId: string) =>
  apiFetch<void>(`/cloud/projects/${projectId}/forms/${formId}/submissions/${submissionId}`, {
    ...write,
    method: 'DELETE',
  });

/** "Spam" or "Not spam" on one submission (decision 66). */
export const markCloudSubmissionSpam = (
  projectId: string,
  formId: string,
  submissionId: string,
  spam: boolean,
) =>
  apiFetch<CloudSubmission>(
    `/cloud/projects/${projectId}/forms/${formId}/submissions/${submissionId}/spam`,
    { ...write, method: 'POST', body: { spam } },
  );

// ── Monitors and status pages (phase 1b) ────────────────────────────────────────────────────

export type CloudMonitorState = 'UNKNOWN' | 'UP' | 'DOWN' | 'PAUSED';

export type CloudMonitor = {
  id: string;
  name: string;
  kind: 'HTTP' | 'HEARTBEAT';
  url: string | null;
  /** HTTP: text the page must (or must not) contain; null when not checked. */
  keyword: string | null;
  keywordMode: 'CONTAINS' | 'NOT_CONTAINS';
  heartbeatUrl: string | null;
  periodMinutes: number | null;
  graceMinutes: number | null;
  projectId: string | null;
  enabled: boolean;
  status: CloudMonitorState;
  statusSince: string;
  lastCheckedAt: string | null;
  lastPingAt: string | null;
  deadlineAt: string | null;
  lastError: string | null;
  certExpiresAt: string | null;
  /** HTTP only: alert when a check answers slower than this (ms); null is off. */
  slowMs: number | null;
  /** Set while a slow episode lasts (the state stays UP). */
  slowSince: string | null;
  alertIds: string[];
  createdAt: string;
};

export type CloudDayUptime = { day: string; ratio: number | null };
export type CloudIncident = {
  start: string;
  end: string | null;
  minutes: number;
  error: string | null;
};

/** Response-time figures of one window in whole ms; null when it has no successful check. */
export type CloudResponseStats = {
  checks: number;
  median: number;
  p95: number;
  average: number;
} | null;

export type CloudResponseWindow = '24h' | '7d' | '30d';

export type CloudMonitorDetail = CloudMonitor & {
  checks: Array<{
    at: string;
    ok: boolean;
    statusCode: number | null;
    responseMs: number | null;
    error: string | null;
  }>;
  uptime30: number | null;
  days: CloudDayUptime[];
  incidents: CloudIncident[];
  /** Null for heartbeats. */
  responseStats: Record<CloudResponseWindow, CloudResponseStats> | null;
};

export type CloudStatusPageSettings = {
  enabled: boolean;
  title: string;
  intro: string | null;
  items: Array<{ monitorId: string; label: string }>;
  /** Email subscriptions to the page's notices (decision 105). */
  subscriptions: boolean;
};

/** On the public page a monitor under a maintenance in progress shows MAINTENANCE. */
export type CloudPublicMonitorState = CloudMonitorState | 'MAINTENANCE';

export type CloudPublicOverall = 'operational' | 'partial' | 'major' | 'maintenance' | 'unknown';

export type CloudNoticeKind = 'INCIDENT' | 'MAINTENANCE';

/** Incidents: INVESTIGATING…RESOLVED; maintenance: its phase from the time (SCHEDULED…COMPLETED). */
export type CloudNoticeState =
  | 'INVESTIGATING'
  | 'IDENTIFIED'
  | 'MONITORING'
  | 'RESOLVED'
  | 'SCHEDULED'
  | 'IN_PROGRESS'
  | 'COMPLETED';

/** A status page notice as the console sees it (architecture 4.13, Notices). */
export type CloudStatusNotice = {
  id: string;
  kind: CloudNoticeKind;
  title: string;
  /** Effective: a maintenance's phase now. */
  state: CloudNoticeState;
  open: boolean;
  monitorIds: string[];
  startsAt: string | null;
  endsAt: string | null;
  resolvedAt: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  /** Newest first; a maintenance note has no state. */
  updates: Array<{
    id: string;
    state: CloudNoticeState | null;
    body: string;
    createdBy: string | null;
    createdAt: string;
  }>;
};

/** A notice on the public page: monitors only by their public labels. */
export type CloudPublicNotice = {
  id: string;
  kind: CloudNoticeKind;
  title: string;
  state: CloudNoticeState;
  monitors: string[];
  startsAt: string | null;
  endsAt: string | null;
  resolvedAt: string | null;
  createdAt: string;
  /** Newest first. */
  updates: Array<{ state: CloudNoticeState | null; body: string; createdAt: string }>;
};

export type CloudPublicStatus = {
  title: string;
  intro: string | null;
  /** The team: the controller of its subscribers' addresses. */
  teamName: string;
  /** The email sign-up is offered (subscriptions on, room under the plan's cap). */
  subscribe: boolean;
  /** The page is the platform's own (decision 151): its canonical is the status host. */
  platform: boolean;
  overall: CloudPublicOverall;
  updatedAt: string;
  monitors: Array<{
    label: string;
    status: CloudPublicMonitorState;
    uptime90: number | null;
    days: CloudDayUptime[];
    incidents: CloudIncident[];
  }>;
  /** Open notices and those closed in the last 14 days, in the page's order. */
  notices: CloudPublicNotice[];
};

export const listCloudMonitors = (team: string) =>
  apiFetch<{ items: CloudMonitor[] }>(`/cloud/teams/${encodeURIComponent(team)}/monitors`, auth);

export const createCloudMonitor = (
  team: string,
  input:
    | {
        kind: 'HTTP';
        name: string;
        url: string;
        keyword?: string;
        keywordMode?: 'CONTAINS' | 'NOT_CONTAINS';
        alertIds: string[];
        slowMs?: number | null;
      }
    | {
        kind: 'HEARTBEAT';
        name: string;
        periodMinutes: number;
        graceMinutes: number;
        alertIds: string[];
      },
) =>
  apiFetch<CloudMonitor>(`/cloud/teams/${encodeURIComponent(team)}/monitors`, {
    ...write,
    method: 'POST',
    body: input,
  });

export const getCloudMonitor = (id: string) =>
  apiFetch<CloudMonitorDetail>(`/cloud/monitors/${id}`, auth);

export const updateCloudMonitor = (
  id: string,
  input: Partial<{
    name: string;
    enabled: boolean;
    alertIds: string[];
    /** `null` switches the text check off. */
    keyword: string | null;
    keywordMode: 'CONTAINS' | 'NOT_CONTAINS';
    slowMs: number | null;
  }>,
) => apiFetch<CloudMonitor>(`/cloud/monitors/${id}`, { ...write, method: 'PATCH', body: input });

export const deleteCloudMonitor = (id: string) =>
  apiFetch<void>(`/cloud/monitors/${id}`, { ...write, method: 'DELETE' });

export const getCloudStatusPage = (team: string) =>
  apiFetch<CloudStatusPageSettings>(`/cloud/teams/${encodeURIComponent(team)}/status-page`, auth);

export const saveCloudStatusPage = (team: string, input: CloudStatusPageSettings) =>
  apiFetch<CloudStatusPageSettings>(`/cloud/teams/${encodeURIComponent(team)}/status-page`, {
    ...write,
    method: 'PUT',
    body: { ...input, intro: input.intro ?? undefined },
  });

export const listCloudStatusNotices = (team: string, open: boolean, page = 1, pageSize = 20) =>
  apiFetch<Paginated<CloudStatusNotice>>(
    `/cloud/teams/${encodeURIComponent(team)}/status-notices`,
    { ...auth, query: { open, page, pageSize } },
  );

export const createCloudStatusNotice = (
  team: string,
  input:
    | {
        kind: 'INCIDENT';
        title: string;
        monitorIds: string[];
        body: string;
        state: CloudNoticeState;
      }
    | {
        kind: 'MAINTENANCE';
        title: string;
        monitorIds: string[];
        body: string;
        startsAt: string;
        endsAt: string;
      },
) =>
  apiFetch<CloudStatusNotice>(`/cloud/teams/${encodeURIComponent(team)}/status-notices`, {
    ...write,
    method: 'POST',
    body: input,
  });

export const updateCloudStatusNotice = (
  id: string,
  input: Partial<{ title: string; monitorIds: string[]; startsAt: string; endsAt: string }>,
) =>
  apiFetch<CloudStatusNotice>(`/cloud/status-notices/${id}`, {
    ...write,
    method: 'PATCH',
    body: input,
  });

export const deleteCloudStatusNotice = (id: string) =>
  apiFetch<void>(`/cloud/status-notices/${id}`, { ...write, method: 'DELETE' });

export const addCloudStatusNoticeUpdate = (
  id: string,
  input: { body: string; state?: CloudNoticeState },
) =>
  apiFetch<CloudStatusNotice>(`/cloud/status-notices/${id}/updates`, {
    ...write,
    method: 'POST',
    body: input,
  });

/** A team's public status (no session; the API caches it 60 s). */
export const getCloudPublicStatus = (team: string) =>
  apiFetch<CloudPublicStatus>(`/cloud/status/${encodeURIComponent(team)}`, { revalidate: 60 });

/**
 * The platform team's public status (decision 151): the same JSON, found by the API through
 * `CLOUD_PLATFORM_TEAM_ID`, never by slug. 404 without the variable or an enabled page.
 */
export const getPlatformPublicStatus = () =>
  apiFetch<CloudPublicStatus>('/cloud/platform/status', { revalidate: 60 });

// ── Email subscriptions to a status page (architecture 4.13, decision 105) ──────────────────

export type CloudStatusSubscriberStatus = 'PENDING' | 'ACTIVE' | 'UNSUBSCRIBED';

export type CloudStatusSubscriber = {
  id: string;
  /** Masked: j***@e***.com. */
  email: string;
  locale: 'en' | 'es';
  status: CloudStatusSubscriberStatus;
  createdAt: string;
  confirmedAt: string | null;
  unsubscribedAt: string | null;
};

export type CloudStatusSubscriberList = {
  counts: { active: number; pending: number; unsubscribed: number };
  limit: number;
  items: Paginated<CloudStatusSubscriber>;
};

export const listCloudStatusSubscribers = (
  team: string,
  status?: CloudStatusSubscriberStatus,
  page = 1,
  pageSize = 20,
) =>
  apiFetch<CloudStatusSubscriberList>(
    `/cloud/teams/${encodeURIComponent(team)}/status-subscribers`,
    { ...auth, query: { status, page, pageSize } },
  );

export const deleteCloudStatusSubscriber = (team: string, id: string) =>
  apiFetch<void>(
    `/cloud/teams/${encodeURIComponent(team)}/status-subscribers/${encodeURIComponent(id)}`,
    { ...write, method: 'DELETE' },
  );

export const deleteAllCloudStatusSubscribers = (team: string) =>
  apiFetch<{ deleted: number }>(`/cloud/teams/${encodeURIComponent(team)}/status-subscribers`, {
    ...write,
    method: 'DELETE',
  });

type SubscriberResult = { teamName: string; teamSlug: string; locale: 'en' | 'es' };

/** Public sign-up: always 202 for an address, so it never reveals who is subscribed. */
export const subscribeToCloudStatus = (
  team: string,
  input: { email: string; locale: 'en' | 'es' },
) =>
  apiFetch<void>(`/cloud/status/${encodeURIComponent(team)}/subscribers`, {
    method: 'POST',
    body: { ...input, acceptPrivacy: true },
    forwardClientIp: true,
  });

/** Sign-up to the platform team's page (the alias; same body and answers). */
export const subscribeToPlatformStatus = (input: { email: string; locale: 'en' | 'es' }) =>
  apiFetch<void>('/cloud/platform/status/subscribers', {
    method: 'POST',
    body: { ...input, acceptPrivacy: true },
    forwardClientIp: true,
  });

/** The emailed link's token: the subscriber becomes active. 400 when unknown or expired. */
export const confirmCloudStatusSubscription = (token: string) =>
  apiFetch<SubscriberResult>('/cloud/status-subscribers/confirm', {
    method: 'POST',
    body: { token },
    forwardClientIp: true,
  });

/** One step, no sign-in; also when already unsubscribed. 404 for an unknown token. */
export const unsubscribeFromCloudStatus = (token: string) =>
  apiFetch<SubscriberResult>('/cloud/status-subscribers/unsubscribe', {
    method: 'POST',
    body: { token },
    forwardClientIp: true,
  });

/** The current Cloud terms for all my teams (session only). */
export const acceptCloudTerms = (termsVersion: string) =>
  apiFetch<void>('/cloud/terms/accept', {
    ...write,
    method: 'POST',
    body: { acceptTerms: true, termsVersion },
  });

// ── Website check API (phase 1b) ────────────────────────────────────────────────────────────

export type CloudAuditReport = {
  id: string;
  url: string;
  finalUrl: string;
  score: number;
  categories: Array<{
    key: string;
    name: string;
    score: number;
    checks: Array<{ id: string; status: 'pass' | 'warn' | 'fail'; title: string; advice: string }>;
  }>;
  createdAt: string;
};

export const runCloudAudit = (input: { url: string; teamSlug: string; locale: 'en' | 'es' }) =>
  apiFetch<CloudAuditReport>('/cloud/audits', {
    ...write,
    method: 'POST',
    body: input,
    signal: AbortSignal.timeout(75_000),
  });

export type CloudAuditListItem = {
  id: string;
  url: string;
  score: number;
  /** `preview`: made for a build's preview; `scheduled`: the weekly check of production. */
  kind: CloudAuditKind;
  createdAt: string;
};

export type CloudAuditKind = 'manual' | 'preview' | 'scheduled';

export const listCloudAudits = (team: string, page = 1) =>
  apiFetch<Paginated<CloudAuditListItem>>(`/cloud/teams/${encodeURIComponent(team)}/audits`, {
    ...auth,
    query: { page, pageSize: 20 },
  });

/** The weekly website check of a project's production (architecture 4.13, decision 81). */
export type CloudProductionChecks = {
  enabled: boolean;
  /** The next run; null when the check is off. */
  nextAt: string | null;
  /** The address checked: the hosting address, never a custom domain. */
  url: string;
  /** The last 12 scheduled checks, newest first. */
  items: Array<{
    id: string;
    score: number;
    categories: { speed: number; mobile: number; seo: number; security: number };
    createdAt: string;
    /** The score or a check got worse than the check before it. */
    dropped: boolean;
  }>;
};

export const getCloudProductionChecks = (projectId: string) =>
  apiFetch<CloudProductionChecks>(`/cloud/projects/${projectId}/production-checks`, auth);

export const setCloudProductionChecks = (projectId: string, productionChecks: boolean) =>
  apiFetch<CloudProject>(`/cloud/projects/${projectId}`, {
    ...write,
    method: 'PATCH',
    body: { productionChecks },
  });

export const getCloudAudit = (id: string, locale: 'en' | 'es') =>
  apiFetch<CloudAuditReport>(`/cloud/audits/${id}`, { ...auth, query: { locale } });

// ── Builds from Git (phase 2) ───────────────────────────────────────────────────────────────

export type CloudGit = {
  installationId: number | null;
  repoId: number | null;
  repo: string | null;
  branch: string;
  rootDir: string;
  installCommand: string;
  buildCommand: string;
  outputDir: string;
  nodeVersion: string;
  buildBranches: boolean;
  buildPullRequests: boolean;
  previewChecks: boolean;
  /** Skip pushes and pull requests that change nothing under `rootDir`. */
  onlyRootChanges: boolean;
};

/** A deploy hook (architecture 4.13); `url` is only in the answer to making it: shown once. */
export type CloudDeployHook = {
  id: string;
  name: string;
  branch: string;
  /** The token's first 12 characters, to recognise it. */
  prefix: string;
  lastCalledAt: string | null;
  createdAt: string;
  createdBy: { id: string; name: string } | null;
  url?: string;
};

export const listCloudHooks = (projectId: string) =>
  apiFetch<{ items: CloudDeployHook[] }>(`/cloud/projects/${projectId}/hooks`, auth);

export const createCloudHook = (projectId: string, input: { name: string; branch?: string }) =>
  apiFetch<CloudDeployHook>(`/cloud/projects/${projectId}/hooks`, {
    ...write,
    method: 'POST',
    body: input,
  });

export const deleteCloudHook = (projectId: string, hookId: string) =>
  apiFetch<void>(`/cloud/projects/${projectId}/hooks/${hookId}`, { ...write, method: 'DELETE' });

export type CloudBuildStatus = 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'CANCELED';

export type CloudBuild = {
  id: string;
  number: number;
  trigger: 'push' | 'pull_request' | 'manual' | 'hook' | 'schedule';
  /** The deploy hook's name when the build came from one (kept after the hook is deleted). */
  hookName: string | null;
  target: 'preview' | 'production';
  branch: string;
  commit: string;
  commitMessage: string | null;
  author: string | null;
  pullRequest: number | null;
  noCache: boolean;
  status: CloudBuildStatus;
  error: string | null;
  deploymentId: string | null;
  /** A production build that deployed as a preview because production was locked (4.13). */
  keptAsPreview: boolean;
  queuedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  /** The website check of the build's preview, when there is one. */
  audit: { id: string; score: number } | null;
};

export const getCloudGithubInstallUrl = (teamSlug: string, projectSlug?: string) =>
  apiFetch<{ url: string }>('/cloud/github/install-url', {
    ...auth,
    query: { teamSlug, projectSlug },
  });

export const linkCloudGithub = (input: { installationId: number; code: string; state: string }) =>
  apiFetch<{
    installation: { id: number; accountLogin: string };
    team: string | null;
    project: string | null;
  }>('/cloud/github/installations', { ...write, method: 'POST', body: input });

export const getCloudTeamGithub = (team: string) =>
  apiFetch<{
    configured: boolean;
    installations: Array<{
      id: number;
      accountLogin: string;
      accountType: string;
      suspended: boolean;
    }>;
  }>(`/cloud/teams/${encodeURIComponent(team)}/github`, auth);

export const listCloudGithubRepos = (team: string, installationId: number) =>
  apiFetch<{
    items: Array<{ id: number; fullName: string; defaultBranch: string; private: boolean }>;
  }>(`/cloud/teams/${encodeURIComponent(team)}/github/repos`, {
    ...auth,
    query: { installationId },
  });

export type CloudFramework =
  'astro' | 'docusaurus' | 'gatsby' | 'next' | 'nuxt' | 'sveltekit' | 'eleventy' | 'cra' | 'vite';

export type CloudDetectNote =
  'next-not-static' | 'sveltekit-no-static-adapter' | 'node-unsupported' | 'no-package-json';

/** Build settings suggested from what a repository contains (4.13, Suggested settings). */
export type CloudDetect = {
  framework: CloudFramework | null;
  buildCommand: string;
  outputDir: string;
  nodeVersion: string;
  nodeFrom: '.nvmrc' | '.node-version' | 'engines' | null;
  notes: CloudDetectNote[];
};

export const detectCloudGithub = (
  team: string,
  query: { installationId: number; repoId: number; branch: string; rootDir: string },
) =>
  // Server Actions only: forwards the visitor's IP, so the API's limit (20 a minute) is theirs.
  apiFetch<CloudDetect>(`/cloud/teams/${encodeURIComponent(team)}/github/detect`, {
    ...write,
    query,
  });

export const getCloudGit = (projectId: string) =>
  apiFetch<CloudGit>(`/cloud/projects/${projectId}/git`, auth);

export const setCloudGit = (
  projectId: string,
  input: Partial<CloudGit> & { installationId: number; repoId: number; branch: string },
) =>
  apiFetch<CloudGit>(`/cloud/projects/${projectId}/git`, { ...write, method: 'PUT', body: input });

export const disconnectCloudGit = (projectId: string) =>
  apiFetch<void>(`/cloud/projects/${projectId}/git`, { ...write, method: 'DELETE' });

export const setCloudRebuildSchedule = (
  projectId: string,
  input: { frequency: CloudRebuildFrequency; minute?: number; hour?: number; weekday?: number },
) =>
  apiFetch<CloudProject>(`/cloud/projects/${projectId}/rebuild-schedule`, {
    ...write,
    method: 'PUT',
    body: input,
  });

/** A project's build variable: names and targets only, never its value. */
export type CloudEnvVar = {
  key: string;
  production: boolean;
  preview: boolean;
  /** The one preview branch it is for; null = every build of its targets. */
  branch: string | null;
  updatedAt: string;
};

export const listCloudEnv = (projectId: string) =>
  apiFetch<{ items: CloudEnvVar[] }>(`/cloud/projects/${projectId}/env`, auth);

export const setCloudEnv = (
  projectId: string,
  input: { key: string; value: string; production: boolean; preview: boolean; branch?: string },
) =>
  apiFetch<unknown>(`/cloud/projects/${projectId}/env`, { ...write, method: 'PUT', body: input });

export type CloudEnvImportInput = {
  /** The `.env` file's text (dotenv syntax, up to 256 KB). */
  content: string;
  production: boolean;
  preview: boolean;
  /** Replace variables that already exist (otherwise they are skipped). */
  overwrite: boolean;
};

/** Keys only, never values. */
export type CloudEnvImportResult = { created: string[]; updated: string[]; skipped: string[] };

/** All or nothing: a `400` with `errors: [{ line, key?, message }]` saves nothing. */
export const importCloudEnv = (projectId: string, input: CloudEnvImportInput) =>
  apiFetch<CloudEnvImportResult>(`/cloud/projects/${projectId}/env/import`, {
    ...write,
    method: 'POST',
    body: input,
  });

/** Deletes a variable: the one of `branch`, or the general one without it. */
export const deleteCloudEnv = (projectId: string, key: string, branch?: string | null) =>
  apiFetch<void>(`/cloud/projects/${projectId}/env`, {
    ...write,
    method: 'DELETE',
    query: { key, branch },
  });

export const listCloudBuilds = (projectId: string, page = 1) =>
  apiFetch<Paginated<CloudBuild>>(`/cloud/projects/${projectId}/builds`, {
    ...auth,
    query: { page, pageSize: 20 },
  });

export const getCloudBuild = (projectId: string, number: number) =>
  apiFetch<CloudBuild & { log: string; logOffset: number }>(
    `/cloud/projects/${projectId}/builds/${number}`,
    auth,
  );

export const startCloudBuild = (projectId: string, branch?: string, noCache = false) =>
  apiFetch<CloudBuild>(`/cloud/projects/${projectId}/builds`, {
    ...write,
    method: 'POST',
    body: { ...(branch ? { branch } : {}), ...(noCache ? { noCache: true } : {}) },
  });

export const cancelCloudBuild = (projectId: string, number: number) =>
  apiFetch<CloudBuild>(`/cloud/projects/${projectId}/builds/${number}/cancel`, {
    ...write,
    method: 'POST',
  });

// ── Web analytics (architecture 4.13 "Web analytics", decision 44) ──────────────────────────

export type CloudAnalyticsPeriod = '24h' | '7d' | '30d' | '90d' | '365d';
export type CloudAnalyticsRow = { key: string; visitors: number; count: number };

export type CloudAnalytics = {
  enabled: boolean;
  snippet: string;
  period: CloudAnalyticsPeriod;
  totals: { visitors: number; pageviews: number };
  /** The window of the same length before this one; `complete` is false when events were pruned. */
  previous: { visitors: number; pageviews: number; complete: boolean };
  series: Array<{ t: string; visitors: number; pageviews: number }>;
  pages: CloudAnalyticsRow[];
  referrers: CloudAnalyticsRow[];
  browsers: CloudAnalyticsRow[];
  os: CloudAnalyticsRow[];
  devices: CloudAnalyticsRow[];
  events: CloudAnalyticsRow[];
};

export const getCloudAnalytics = (projectId: string, period: CloudAnalyticsPeriod) =>
  apiFetch<CloudAnalytics>(`/cloud/projects/${projectId}/analytics`, {
    ...auth,
    query: { period },
  });

export const exportCloudAnalytics = (projectId: string, period: CloudAnalyticsPeriod) =>
  apiFetch<string>(`/cloud/projects/${projectId}/analytics.csv`, {
    ...auth,
    query: { period },
    responseType: 'text',
    forwardClientIp: true,
    signal: AbortSignal.timeout(30_000),
  });

export type CloudAnalyticsReport = Omit<CloudAnalytics, 'enabled' | 'snippet'>;
export type CloudSharedAnalytics = CloudAnalyticsReport & { project: { name: string } };
export type CloudAnalyticsShare = { enabled: boolean; url?: string; token?: string };

export const getCloudAnalyticsShare = (projectId: string) =>
  apiFetch<CloudAnalyticsShare>(`/cloud/projects/${projectId}/analytics/share`, auth);

export const shareCloudAnalytics = (projectId: string) =>
  apiFetch<{ url: string; token: string }>(`/cloud/projects/${projectId}/analytics/share`, {
    ...write,
    method: 'POST',
  });

export const unshareCloudAnalytics = (projectId: string) =>
  apiFetch<void>(`/cloud/projects/${projectId}/analytics/share`, { ...write, method: 'DELETE' });

/** A project's analytics through its public link (no session; never cached, so stopping sharing is immediate). */
export const getSharedAnalytics = (token: string, period: CloudAnalyticsPeriod) =>
  apiFetch<CloudSharedAnalytics>(`/cloud/analytics/shared/${encodeURIComponent(token)}`, {
    cache: 'no-store',
    forwardClientIp: true,
    query: { period },
  });

export const setCloudAnalytics = (projectId: string, enabled: boolean) =>
  apiFetch<{ enabled: boolean; snippet: string }>(`/cloud/projects/${projectId}/analytics`, {
    ...write,
    method: 'PATCH',
    body: { enabled },
  });

// ── Key-value store (architecture 4.13 "Key-value store", decision 45) ──────────────────────

export type CloudKvItem = {
  key: string;
  size: number;
  expiresAt: string | null;
  updatedAt: string;
};
export type CloudKvEntry = CloudKvItem & { value: unknown };
export type CloudKvList = {
  items: CloudKvItem[];
  cursor: string | null;
  usage: { keys: number; bytes: number; maxKeys: number; maxBytes: number };
};

const kvPath = (projectId: string, key: string) =>
  `/cloud/projects/${projectId}/kv/${encodeURIComponent(key)}`;

export const listCloudKv = (projectId: string, prefix?: string, cursor?: string) =>
  apiFetch<CloudKvList>(`/cloud/projects/${projectId}/kv`, {
    ...auth,
    query: { prefix: prefix || undefined, cursor: cursor || undefined, limit: 50 },
  });

export const getCloudKv = (projectId: string, key: string) =>
  apiFetch<CloudKvEntry>(kvPath(projectId, key), auth);

export const putCloudKv = (projectId: string, key: string, value: unknown, ttl?: number) =>
  apiFetch<CloudKvEntry>(kvPath(projectId, key), {
    ...write,
    method: 'PUT',
    body: { value, ttl },
  });

export const deleteCloudKv = (projectId: string, key: string) =>
  apiFetch<void>(kvPath(projectId, key), { ...write, method: 'DELETE' });

// ── Plans and billing (architecture 4.13 "Plans and billing", decision 46) ─────────────────

export type CloudBilling = {
  available: boolean;
  plan: 'FREE' | 'PRO';
  price: { amount: number; currency: string; interval: string | null; vatPercent: number } | null;
  subscription: {
    status: string;
    currentPeriodEnd: string | null;
    cancelAtPeriodEnd: boolean;
  } | null;
  limits: { FREE: Record<string, number>; PRO: Record<string, number> };
};

export const getCloudBilling = (team: string) =>
  apiFetch<CloudBilling>(`/cloud/teams/${encodeURIComponent(team)}/billing`, auth);

export type CloudPlanOffer = Pick<CloudBilling, 'available' | 'price' | 'limits'>;

/**
 * Both plans for the landing; cached like public content. Null while PRO isn't sold, and when it
 * doesn't answer soon: the landing never waits long for it.
 */
export async function getPublicCloudPlan() {
  const offer = await apiFetch<CloudPlanOffer>('/cloud/plan/offer', {
    revalidate: 300,
    signal: AbortSignal.timeout(3000),
  }).catch(() => null);
  return offer?.available ? offer : null;
}

export const cloudBillingLink = (team: string, kind: 'checkout' | 'portal', locale: string) =>
  apiFetch<{ url: string }>(`/cloud/teams/${encodeURIComponent(team)}/billing/${kind}`, {
    ...write,
    method: 'POST',
    body: { locale },
  });

// ── Managed databases (architecture 4.13 "Databases", decision 47) ──────────────────────────

export type CloudDatabase = {
  id: string;
  name: string;
  host: string;
  port: number;
  database: string;
  user: string;
  sizeBytes: number;
  maxBytes: number;
  readOnly: boolean;
  blocked: boolean;
  connectionUrl: string;
  createdAt: string;
};

export const listCloudDatabases = (projectId: string) =>
  apiFetch<{ configured: boolean; items: CloudDatabase[] }>(
    `/cloud/projects/${projectId}/databases`,
    auth,
  );

export const createCloudDatabase = (projectId: string, name: string) =>
  apiFetch<CloudDatabase & { password: string }>(`/cloud/projects/${projectId}/databases`, {
    ...write,
    method: 'POST',
    body: { name },
  });

export const resetCloudDatabase = (projectId: string, id: string) =>
  apiFetch<CloudDatabase & { password: string }>(
    `/cloud/projects/${projectId}/databases/${id}/password`,
    { ...write, method: 'POST' },
  );

export const deleteCloudDatabase = (projectId: string, id: string) =>
  apiFetch<void>(`/cloud/projects/${projectId}/databases/${id}`, { ...write, method: 'DELETE' });

// ── Object storage (architecture 4.13 "Object storage", decision 48) ────────────────────────

export type CloudBucketKey = {
  id: string;
  name: string;
  accessKeyId: string;
  write: boolean;
  createdAt: string;
};

export type CloudBucket = {
  id: string;
  name: string;
  endpoint: string;
  region: string;
  sizeBytes: number | null;
  objects: number | null;
  maxBytes: number;
  maxObjects: number;
  /** Public read (decision 111): anyone with `publicUrl` + a file's key can download it. */
  public: boolean;
  /** `https://s3.<domain>/_public/<bucket>/` while public, else null. */
  publicUrl: string | null;
  cors: CloudBucketCors | null;
  keys: CloudBucketKey[];
  createdAt: string;
};

export type CloudCorsMethod = 'GET' | 'HEAD' | 'PUT' | 'POST' | 'DELETE';

/** A bucket's one CORS rule (architecture 4.13 "Object storage", decision 111). */
export type CloudBucketCors = {
  origins: string[];
  methods: CloudCorsMethod[];
  headers: string[];
  exposeHeaders: string[];
  maxAge: number;
};

export const listCloudBuckets = (projectId: string) =>
  apiFetch<{
    configured: boolean;
    endpoint: string | null;
    region: string | null;
    /** Public buckets this project may have on its plan, and how many it has. */
    publicLimit: number;
    publicCount: number;
    items: CloudBucket[];
  }>(`/cloud/projects/${projectId}/buckets`, auth);

/** Public read on or off, or the CORS rule (null clears it); ADMIN. 409 past the plan. */
export const updateCloudBucket = (
  projectId: string,
  bucketId: string,
  input: { public?: boolean; cors?: CorsRuleInput | null },
) =>
  apiFetch<CloudBucket>(`/cloud/projects/${projectId}/buckets/${bucketId}`, {
    ...write,
    method: 'PATCH',
    body: input,
  });

export const createCloudBucket = (projectId: string, name: string) =>
  apiFetch<CloudBucket>(`/cloud/projects/${projectId}/buckets`, {
    ...write,
    method: 'POST',
    body: { name },
  });

export const deleteCloudBucket = (projectId: string, bucketId: string) =>
  apiFetch<void>(`/cloud/projects/${projectId}/buckets/${bucketId}`, {
    ...write,
    method: 'DELETE',
  });

export const createCloudBucketKey = (
  projectId: string,
  bucketId: string,
  input: { name: string; write: boolean },
) =>
  apiFetch<CloudBucketKey & { secretAccessKey: string }>(
    `/cloud/projects/${projectId}/buckets/${bucketId}/keys`,
    { ...write, method: 'POST', body: input },
  );

export const deleteCloudBucketKey = (projectId: string, bucketId: string, keyId: string) =>
  apiFetch<void>(`/cloud/projects/${projectId}/buckets/${bucketId}/keys/${keyId}`, {
    ...write,
    method: 'DELETE',
  });

// ── Preview comments (architecture 4.13 "Preview comments", decision 111) ─────────────────

export type CloudComment = {
  id: string;
  /** Plain text: never rendered as HTML. */
  body: string;
  author: { id: string | null; name: string };
  mentions: { id: string; name: string }[];
  createdAt: string;
};

export type CloudCommentThread = {
  id: string;
  /** Null once the hourly cleanup deleted the deployment (its pins can't be opened then). */
  deploymentId: string | null;
  deploymentShort: string;
  path: string;
  x: number;
  y: number;
  selector: string | null;
  viewportWidth: number | null;
  resolvedAt: string | null;
  resolvedBy: { id: string | null; name: string } | null;
  createdAt: string;
  lastCommentAt: string;
  comments: CloudComment[];
};

export type CloudCommentStatus = 'open' | 'resolved' | 'all';

export const listCloudComments = (
  projectId: string,
  filters: { status?: CloudCommentStatus; deploymentId?: string; path?: string } = {},
) =>
  apiFetch<{ open: number; items: CloudCommentThread[] }>(`/cloud/projects/${projectId}/comments`, {
    ...auth,
    query: filters,
  });

export const replyCloudComment = (
  projectId: string,
  threadId: string,
  input: { body: string; mentions?: string[] },
) =>
  apiFetch<CloudComment>(`/cloud/projects/${projectId}/comments/${threadId}/comments`, {
    ...write,
    method: 'POST',
    body: input,
  });

export const resolveCloudCommentThread = (projectId: string, threadId: string, resolved: boolean) =>
  apiFetch<CloudCommentThread>(`/cloud/projects/${projectId}/comments/${threadId}`, {
    ...write,
    method: 'PATCH',
    body: { resolved },
  });

export const deleteCloudComment = (projectId: string, threadId: string, commentId: string) =>
  apiFetch<void>(`/cloud/projects/${projectId}/comments/${threadId}/comments/${commentId}`, {
    ...write,
    method: 'DELETE',
  });

/** The deployment's comments page with a 2-hour token in its fragment (session only). */
export const createCloudCommentSession = (
  projectId: string,
  input: { deploymentId: string; path?: string },
) =>
  apiFetch<{ url: string; expiresAt: string }>(`/cloud/projects/${projectId}/comments/session`, {
    ...write,
    method: 'POST',
    body: input,
  });

// ── Disk guard (architecture 4.13 "Disk guard (one server)", decision 49) ─────────────────

export type AdminCloudDisk = {
  state: 'ok' | 'low' | 'full' | null;
  totalBytes: number | null;
  freeBytes: number | null;
  lowBytes: number;
  minBytes: number;
  deploymentsBytes: number;
  databasesBytes: number;
  bucketsBytes: number;
};

export const adminCloudDisk = () => apiFetch<AdminCloudDisk>('/admin/cloud/disk', auth);

/** The build server's state (architecture 4.13 "Watching the build server", decision 167). */
export type AdminCloudBuilder = {
  state: 'off' | 'unknown' | 'ok' | 'waiting' | 'silent';
  lastSeenAt: string | null;
  queued: number;
  running: number;
  oldestWaitingAt: string | null;
};

export const adminCloudBuilder = () => apiFetch<AdminCloudBuilder>('/admin/cloud/builder', auth);

// ── The apps' machines (architecture 8.5, slice 2) ──────────────────────────────────────────

export type CloudRunnerMachine = 'OWNER' | 'USERS';
export type CloudRunnerState = 'untrusted' | 'never' | 'ok' | 'silent';
export type CloudInstanceState =
  'preparing' | 'starting' | 'running' | 'crashed' | 'failed' | 'stopping';

/** An app on a machine, as the machine last reported it. Every reported value may be null. */
export type CloudRunnerInstance = {
  id: string;
  testApp: boolean;
  state: CloudInstanceState | null;
  restarts: number | null;
  startedAt: string | null;
  memoryBytes: number | null;
  exitCode: number | null;
  /** Text written by the machine or the app: never HTML, never a link. */
  error: string | null;
  output: string | null;
  reportedAt: string | null;
};

export type CloudRunner = {
  id: string;
  name: string;
  machine: CloudRunnerMachine;
  address: string;
  trusted: boolean;
  state: CloudRunnerState;
  lastSeenAt: string | null;
  version: string | null;
  memoryFreeMb: number | null;
  diskFreeMb: number | null;
  error: string | null;
  strayInstances: number;
  /** How many more apps of the test app's size fit. */
  places: number;
  instances: CloudRunnerInstance[];
  createdAt: string;
};

export const adminCloudRunners = () => apiFetch<CloudRunner[]>('/admin/cloud/runners', auth);

export const createCloudRunner = (input: {
  name: string;
  machine: CloudRunnerMachine;
  address: string;
  fingerprint: string;
}) => apiFetch<CloudRunner>('/admin/cloud/runners', { ...write, method: 'POST', body: input });

/** `fingerprint: null` stops trusting the machine at once. */
export const updateCloudRunner = (
  id: string,
  input: { name?: string; address?: string; fingerprint?: string | null },
) =>
  apiFetch<CloudRunner>(`/admin/cloud/runners/${id}`, { ...write, method: 'PATCH', body: input });

export const deleteCloudRunner = (id: string) =>
  apiFetch<void>(`/admin/cloud/runners/${id}`, { ...write, method: 'DELETE' });

export const startCloudTestApp = (id: string) =>
  apiFetch<CloudRunner>(`/admin/cloud/runners/${id}/test-app`, { ...write, method: 'POST' });

export const stopCloudTestApp = (id: string) =>
  apiFetch<void>(`/admin/cloud/runners/${id}/test-app`, { ...write, method: 'DELETE' });
