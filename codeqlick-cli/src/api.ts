import { openAsBlob } from 'node:fs';
import { VERSION } from './version.ts';

/** A field's (or a file line's) problem in a refused request. */
export interface ApiFieldError {
  path: string;
  message: string;
  line?: number;
  key?: string;
}

/** A failed API call: the problem details' text and status, and its field errors. */
export class ApiError extends Error {
  readonly status: number;
  /** The per-field problems of a 400 (`codeqlick.json`: the exact path of each). */
  readonly errors: ApiFieldError[];

  constructor(status: number, message: string, errors: ApiFieldError[] = []) {
    super(message);
    this.status = status;
    this.errors = errors;
  }
}

/** One problem of a `codeqlick.json`: where it is and what is wrong. */
export interface ConfigError {
  path: string;
  message: string;
}

/** The answer of `POST /cloud/config/check` (always 200). */
export type ConfigCheck =
  | {
      ok: true;
      summary: {
        redirects: number;
        rewrites: number;
        headers: number;
        cleanUrls: boolean;
        trailingSlash: boolean | null;
      };
    }
  | { ok: false; errors: ConfigError[] };

/** One line per problem, `path: message`, indented. */
export function formatConfigErrors(errors: ConfigError[]): string[] {
  return errors.map((e) => `  ${e.path ? `${e.path}: ` : ''}${e.message}`);
}

/** The text to print for a failed call: the reason, then the problems with their paths. */
export function formatApiError(error: ApiError): string {
  if (error.errors.length === 0) return error.message;
  const lines = formatConfigErrors(error.errors);
  // Without a `detail` the message is already the joined problems: don't say them twice.
  const joined = error.errors.map((e) => `${e.path}: ${e.message}`).join('; ');
  return error.message === joined ? lines.join('\n') : [error.message, ...lines].join('\n');
}

export interface Team {
  id: string;
  slug: string;
  name: string;
  role: 'OWNER' | 'ADMIN' | 'MEMBER';
  plan: string;
}

export interface Me {
  user: { id: string; name: string; email: string };
  via: 'session' | 'token';
  token: { id: string; name: string; teamId: string | null } | null;
  teams: Team[];
}

export interface Deployment {
  id: string;
  shortId: string;
  url: string;
  target: 'preview' | 'production';
  isProduction: boolean;
  message: string | null;
  commit: string | null;
  branch: string | null;
  sizeBytes: number;
  fileCount: number;
  createdBy: { id: string; name: string } | null;
  viaToken: string | null;
  createdAt: string;
}

export interface DeploymentFile {
  path: string;
  size: number;
}

export interface DeploymentFiles {
  items: DeploymentFile[];
  count: number;
  totalBytes: number;
}

export interface DeploymentComparison {
  deploymentId: string;
  withId: string;
  added: DeploymentFile[];
  removed: DeploymentFile[];
  changed: Array<DeploymentFile & { previousSize: number }>;
  unchanged: number;
  totalBytes: number;
  withTotalBytes: number;
}

export interface Project {
  id: string;
  slug: string;
  name: string;
  team: { slug: string; name: string };
  url: string;
  production: Deployment | null;
  domains: Array<{ name: string; state: string }>;
  suspended: { at: string; reason: string } | null;
  protection: ProtectionMode;
  /** Set after a rollback: builds from Git deploy as previews until it's lifted. */
  productionLock: { at: string; by: { id: string; name: string } | null } | null;
}

/** Which addresses ask visitors for a password: none, the deployments', or every one. */
export type ProtectionMode = 'OFF' | 'PREVIEWS' | 'ALL';
export type ProtectionDays = 1 | 7 | 30;

export interface Protection {
  mode: ProtectionMode;
  days: ProtectionDays;
  hasPassword: boolean;
  updatedAt: string | null;
  /** The bypass token for automation (never the token itself); null when none is set. */
  bypass: ProtectionBypass | null;
}

export interface ProtectionBypass {
  prefix: string;
  createdAt: string;
  createdBy: { id: string; name: string } | null;
  lastUsedAt: string | null;
}

/** What creating a bypass token answers: the only time the token itself is returned. */
export interface BypassCreated {
  token: string;
  prefix: string;
  createdAt: string;
}

export interface ProtectionInput {
  mode: ProtectionMode;
  password?: string;
  days?: ProtectionDays;
}

export interface Domain {
  id: string;
  name: string;
  state: 'PENDING' | 'VERIFIED' | 'LIVE' | 'ERROR';
  dns: Array<{ type: string; name: string; value: string; ok: boolean }>;
  lastError: string | null;
}

export interface AuditReport {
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
}

export interface GitSettings {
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
  previewChecks?: boolean;
}

export interface GitSettingsInput {
  installationId: number;
  repoId: number;
  branch: string;
  rootDir?: string;
  installCommand?: string;
  buildCommand?: string;
  outputDir?: string;
  nodeVersion?: string;
}

export type Framework =
  'astro' | 'docusaurus' | 'gatsby' | 'next' | 'nuxt' | 'sveltekit' | 'eleventy' | 'cra' | 'vite';

export type DetectNote =
  'next-not-static' | 'sveltekit-no-static-adapter' | 'node-unsupported' | 'no-package-json';

/** The build settings suggested from what a repository contains (architecture 4.13). */
export interface DetectedSettings {
  framework: Framework | null;
  buildCommand: string;
  outputDir: string;
  nodeVersion: string;
  nodeFrom: '.nvmrc' | '.node-version' | 'engines' | null;
  notes: DetectNote[];
}

export interface TeamGithub {
  configured: boolean;
  installations: Array<{
    id: number;
    accountLogin: string;
    accountType: string;
    suspended: boolean;
  }>;
}

export interface GithubRepo {
  id: number;
  fullName: string;
  defaultBranch: string;
  private: boolean;
}

export interface EnvVar {
  key: string;
  production: boolean;
  preview: boolean;
  /** The one preview branch it is for; null = every build of its targets. */
  branch: string | null;
  updatedAt: string;
}

export interface EnvImportInput {
  /** The `.env` file's text (at most 256 KB). */
  content: string;
  production: boolean;
  preview: boolean;
  /** Replace the variables that already exist (otherwise they're skipped). */
  overwrite: boolean;
}

/** What an import did, by name (values never come back). */
export interface EnvImportResult {
  created: string[];
  updated: string[];
  skipped: string[];
}

export type BuildStatus = 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'CANCELED';

export interface Build {
  id: string;
  number: number;
  trigger: 'push' | 'pull_request' | 'manual' | 'hook' | 'schedule';
  hookName: string | null;
  target: 'preview' | 'production';
  branch: string;
  commit: string;
  commitMessage: string | null;
  author: string | null;
  pullRequest: number | null;
  status: BuildStatus;
  error: string | null;
  deploymentId: string | null;
  noCache: boolean;
  queuedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
}

export interface DeployHook {
  id: string;
  name: string;
  branch: string;
  prefix: string;
  lastCalledAt: string | null;
  createdAt: string;
  createdBy: { id: string; name: string } | null;
  /** Only in the answer to creating one: the full URL, shown once. */
  url?: string;
}

export interface BuildDetail extends Build {
  log: string;
  logOffset: number;
}

export type DevicePoll =
  | { status: 'pending' | 'denied' | 'expired' }
  | { status: 'approved'; token: string; user: { id: string; name: string; email: string } };

export interface DeviceStart {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string;
  expiresIn: number;
  interval: number;
}

/** A client project's brief, as its release key reads it (`GET /brief`). */
export interface ClientBrief {
  project: { id: string; name: string };
  status: 'NONE' | 'REQUESTED' | 'SUBMITTED';
  answers: Record<string, string | null | undefined>;
  requestedAt: string | null;
  submittedAt: string | null;
  updatedAt: string | null;
}

/** A draft update (`POST /drafts`); with a `version` it becomes a release. */
export interface ClientDraft {
  title: string;
  body: string;
  version?: string;
  environment?: string;
  url?: string;
}

export interface ClientTask {
  id: string;
  title: string;
  description: string | null;
  status: 'TODO' | 'IN_PROGRESS' | 'DONE';
  /** The support request it came from. */
  ticket: { id: string; number: number } | null;
}

const USER_AGENT = `codeqlick-cli/${VERSION}`;

/** The API's problem details (architecture 4.4) as an ApiError. */
function problemError(status: number, data: unknown): ApiError {
  const problem = (data ?? {}) as {
    detail?: string;
    title?: string;
    errors?: ApiFieldError[];
  };
  const fields = problem.errors?.map((e) => `${e.path}: ${e.message}`).join('; ');
  return new ApiError(
    status,
    problem.detail ?? fields ?? problem.title ?? `HTTP ${status}`,
    Array.isArray(problem.errors) ? problem.errors : [],
  );
}

/** The Cloud API (`/v1/cloud`), with the token when there is one. */
export type AnalyticsPeriod = '24h' | '7d' | '30d' | '90d' | '365d';
export interface AnalyticsRow {
  key: string;
  visitors: number;
  count: number;
}
export interface Analytics {
  enabled: boolean;
  snippet: string;
  period: AnalyticsPeriod;
  totals: { visitors: number; pageviews: number };
  previous: { visitors: number; pageviews: number; complete: boolean };
  series: Array<{ t: string; visitors: number; pageviews: number }>;
  pages: AnalyticsRow[];
  referrers: AnalyticsRow[];
  browsers: AnalyticsRow[];
  os: AnalyticsRow[];
  devices: AnalyticsRow[];
  events: AnalyticsRow[];
}

export interface KvItem {
  key: string;
  size: number;
  expiresAt: string | null;
  updatedAt: string;
}
export interface KvEntry extends KvItem {
  value: unknown;
}
export interface KvList {
  items: KvItem[];
  cursor: string | null;
  usage: { keys: number; bytes: number; maxKeys: number; maxBytes: number };
}

export type MonitorKind = 'HTTP' | 'HEARTBEAT';
export type MonitorStatus = 'UP' | 'DOWN' | 'PAUSED' | 'UNKNOWN';
/** A monitor as the API lists it (`MonitorView`). */
export interface Monitor {
  id: string;
  name: string;
  kind: MonitorKind;
  url: string | null;
  keyword: string | null;
  keywordMode: 'CONTAINS' | 'NOT_CONTAINS';
  heartbeatUrl: string | null;
  periodMinutes: number | null;
  graceMinutes: number | null;
  projectId: string | null;
  enabled: boolean;
  status: MonitorStatus;
  statusSince: string;
  lastCheckedAt: string | null;
  lastPingAt: string | null;
  deadlineAt: string | null;
  lastError: string | null;
  certExpiresAt: string | null;
  alertIds: string[];
  createdAt: string;
}

/** A project's PostgreSQL database (`connectionUrl` without the password). */
export interface CloudDatabase {
  id: string;
  name: string;
  host: string;
  port: number;
  database: string;
  user: string;
  sizeBytes: number;
  maxBytes: number;
  readOnly: boolean;
  connectionUrl: string;
  createdAt: string;
}

/** What creating a database or resetting its password answers: the password, once. */
export interface CloudDatabaseSecret extends CloudDatabase {
  password: string;
}

export interface CloudDatabases {
  configured: boolean;
  items: CloudDatabase[];
}

export type CorsMethod = 'GET' | 'HEAD' | 'PUT' | 'POST' | 'DELETE';

/** A bucket's CORS rule. */
export interface CorsRule {
  origins: string[];
  methods: CorsMethod[];
  headers: string[];
  exposeHeaders: string[];
  maxAge: number;
}

/** A CORS rule as sent: the API fills in the defaults of what is left out. */
export interface CorsInput {
  origins: string[];
  methods?: CorsMethod[];
  headers?: string[];
  exposeHeaders?: string[];
  maxAge?: number;
}

export interface CloudBucketKey {
  id: string;
  name: string;
  accessKeyId: string;
  write: boolean;
  createdAt: string;
}

/** What creating an access key answers: the secret, once. */
export interface CloudBucketKeySecret extends CloudBucketKey {
  secretAccessKey: string;
}

export interface CloudBucket {
  id: string;
  name: string;
  endpoint: string;
  region: string;
  sizeBytes: number;
  objects: number;
  maxBytes: number;
  maxObjects: number;
  public: boolean;
  publicUrl: string | null;
  cors: CorsRule | null;
  keys: CloudBucketKey[];
  createdAt: string;
}

export interface CloudBuckets {
  configured: boolean;
  endpoint: string;
  region: string;
  publicLimit: number;
  publicCount: number;
  items: CloudBucket[];
}

export class Api {
  private readonly base: string;
  private readonly token: string | undefined;

  constructor(base: string, token?: string) {
    this.base = base;
    this.token = token;
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers = this.headers('application/json');
    let payload: FormData | string | undefined;
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    let response: Response;
    try {
      response = await fetch(`${this.base}${path}`, { method, headers, body: payload });
    } catch (error) {
      throw new ApiError(0, `Can't reach ${this.base} (${(error as Error).message})`);
    }
    if (response.status === 204) return undefined as T;
    const text = await response.text();
    let data: unknown = undefined;
    try {
      data = text ? JSON.parse(text) : undefined;
    } catch {
      // Not JSON.
    }
    if (!response.ok) throw problemError(response.status, data);
    return data as T;
  }

  private headers(accept: string): Record<string, string> {
    const headers: Record<string, string> = { Accept: accept, 'User-Agent': USER_AGENT };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    return headers;
  }

  /** A GET whose body is read as a stream (a download), or the API's problem when it fails. */
  private async stream(path: string, accept: string): Promise<ReadableStream<Uint8Array>> {
    let response: Response;
    try {
      response = await fetch(`${this.base}${path}`, { headers: this.headers(accept) });
    } catch (error) {
      throw new ApiError(0, `Can't reach ${this.base} (${(error as Error).message})`);
    }
    if (!response.ok || !response.body) {
      const text = await response.text();
      let data: unknown = undefined;
      try {
        data = text ? JSON.parse(text) : undefined;
      } catch {
        // Not JSON.
      }
      throw problemError(response.status, data);
    }
    return response.body;
  }

  /** A deployment's files as a `tar.gz` stream (built by the API while it is read). */
  archive = (project: string, deployment: string) =>
    this.stream(
      `/cloud/projects/${project}/deployments/${deployment}/archive`,
      'application/gzip, application/json',
    );

  /** A build's whole kept log as a text stream (the log download route). */
  buildLog = (project: string, number: number) =>
    this.stream(`/cloud/projects/${project}/builds/${number}/log`, 'text/plain, application/json');

  me = () => this.request<Me>('GET', '/cloud/me');
  projects = (team: string) =>
    this.request<{ items: Project[] }>(
      'GET',
      `/cloud/teams/${encodeURIComponent(team)}/projects`,
    ).then((r) => r.items);
  createProject = (team: string, name: string, slug: string) =>
    this.request<Project>('POST', `/cloud/teams/${encodeURIComponent(team)}/projects`, {
      name,
      slug,
    });
  deployments = (project: string, page = 1) =>
    this.request<{ items: Deployment[]; totalPages: number }>(
      'GET',
      `/cloud/projects/${project}/deployments?page=${page}&pageSize=50`,
    );
  promote = (project: string, deployment: string) =>
    this.request<Project>('POST', `/cloud/projects/${project}/deployments/${deployment}/promote`);
  unlockProduction = (project: string) =>
    this.request<Project>('POST', `/cloud/projects/${project}/production/unlock`);
  files = (project: string, deployment: string) =>
    this.request<DeploymentFiles>(
      'GET',
      `/cloud/projects/${project}/deployments/${deployment}/files`,
    );
  compare = (project: string, deployment: string, other: string) =>
    this.request<DeploymentComparison>(
      'GET',
      `/cloud/projects/${project}/deployments/${deployment}/compare?with=${encodeURIComponent(other)}`,
    );
  domains = (project: string) =>
    this.request<{ items: Domain[] }>('GET', `/cloud/projects/${project}/domains`).then(
      (r) => r.items,
    );
  addDomain = (project: string, name: string) =>
    this.request<Domain>('POST', `/cloud/projects/${project}/domains`, { name });
  checkDomain = (project: string, id: string) =>
    this.request<Domain>('POST', `/cloud/projects/${project}/domains/${id}/check`);
  removeDomain = (project: string, id: string) =>
    this.request<void>('DELETE', `/cloud/projects/${project}/domains/${id}`);
  protection = (project: string) =>
    this.request<Protection>('GET', `/cloud/projects/${project}/protection`);
  setProtection = (project: string, settings: ProtectionInput) =>
    this.request<Protection>('PUT', `/cloud/projects/${project}/protection`, settings);
  createBypass = (project: string) =>
    this.request<BypassCreated>('POST', `/cloud/projects/${project}/protection/bypass`);
  revokeBypass = (project: string) =>
    this.request<void>('DELETE', `/cloud/projects/${project}/protection/bypass`);
  audit = (teamSlug: string, url: string, locale: string) =>
    this.request<AuditReport>('POST', '/cloud/audits', { teamSlug, url, locale });
  teamGithub = (team: string) =>
    this.request<TeamGithub>('GET', `/cloud/teams/${encodeURIComponent(team)}/github`);
  repos = (team: string, installationId: number) =>
    this.request<{ items: GithubRepo[] }>(
      'GET',
      `/cloud/teams/${encodeURIComponent(team)}/github/repos?installationId=${installationId}`,
    ).then((r) => r.items);
  detect = (
    team: string,
    input: { installationId: number; repoId: number; branch: string; rootDir: string },
  ) => {
    const query = new URLSearchParams({
      installationId: String(input.installationId),
      repoId: String(input.repoId),
      branch: input.branch,
      rootDir: input.rootDir,
    });
    return this.request<DetectedSettings>(
      'GET',
      `/cloud/teams/${encodeURIComponent(team)}/github/detect?${query.toString()}`,
    );
  };
  git = (project: string) => this.request<GitSettings>('GET', `/cloud/projects/${project}/git`);
  setGit = (project: string, settings: GitSettingsInput) =>
    this.request<GitSettings>('PUT', `/cloud/projects/${project}/git`, settings);
  disconnectGit = (project: string) =>
    this.request<void>('DELETE', `/cloud/projects/${project}/git`);
  env = (project: string) =>
    this.request<{ items: EnvVar[] }>('GET', `/cloud/projects/${project}/env`).then((r) => r.items);
  setEnv = (
    project: string,
    variable: {
      key: string;
      value: string;
      production: boolean;
      preview: boolean;
      branch?: string;
    },
  ) =>
    this.request<{ items: EnvVar[] }>('PUT', `/cloud/projects/${project}/env`, variable).then(
      (r) => r.items,
    );
  importEnv = (project: string, input: EnvImportInput) =>
    this.request<EnvImportResult>('POST', `/cloud/projects/${project}/env/import`, input);
  /** Deletes a variable: the one of `branch`, or the general one without it. */
  deleteEnv = (project: string, key: string, branch?: string) =>
    this.request<void>(
      'DELETE',
      `/cloud/projects/${project}/env?key=${encodeURIComponent(key)}${
        branch ? `&branch=${encodeURIComponent(branch)}` : ''
      }`,
    );
  builds = (project: string, pageSize = 20) =>
    this.request<{ items: Build[] }>(
      'GET',
      `/cloud/projects/${project}/builds?page=1&pageSize=${pageSize}`,
    ).then((r) => r.items);
  build = (project: string, number: number, after = 0) =>
    this.request<BuildDetail>('GET', `/cloud/projects/${project}/builds/${number}?after=${after}`);
  startBuild = (project: string, branch?: string, noCache?: boolean) =>
    this.request<Build>('POST', `/cloud/projects/${project}/builds`, {
      ...(branch ? { branch } : {}),
      ...(noCache ? { noCache: true } : {}),
    });
  cancelBuild = (project: string, number: number) =>
    this.request<Build>('POST', `/cloud/projects/${project}/builds/${number}/cancel`);
  hooks = (project: string) =>
    this.request<{ items: DeployHook[] }>('GET', `/cloud/projects/${project}/hooks`).then(
      (r) => r.items,
    );
  createHook = (project: string, name: string, branch?: string) =>
    this.request<DeployHook>('POST', `/cloud/projects/${project}/hooks`, {
      name,
      ...(branch ? { branch } : {}),
    });
  deleteHook = (project: string, id: string) =>
    this.request<void>('DELETE', `/cloud/projects/${project}/hooks/${encodeURIComponent(id)}`);
  analytics = (project: string, period: AnalyticsPeriod) =>
    this.request<Analytics>('GET', `/cloud/projects/${project}/analytics?period=${period}`);
  kvList = (project: string, prefix?: string, cursor?: string) => {
    const query = new URLSearchParams({ limit: '100' });
    if (prefix) query.set('prefix', prefix);
    if (cursor) query.set('cursor', cursor);
    return this.request<KvList>('GET', `/cloud/projects/${project}/kv?${query.toString()}`);
  };
  kvGet = (project: string, key: string) =>
    this.request<KvEntry>('GET', `/cloud/projects/${project}/kv/${encodeURIComponent(key)}`);
  kvSet = (project: string, key: string, value: unknown, ttl?: number) =>
    this.request<KvEntry>('PUT', `/cloud/projects/${project}/kv/${encodeURIComponent(key)}`, {
      value,
      ttl,
    });
  kvDelete = (project: string, key: string) =>
    this.request<void>('DELETE', `/cloud/projects/${project}/kv/${encodeURIComponent(key)}`);
  kvIncr = (project: string, key: string, by: number) =>
    this.request<{ key: string; value: number }>(
      'POST',
      `/cloud/projects/${project}/kv/${encodeURIComponent(key)}/incr`,
      { by },
    );
  databases = (project: string) =>
    this.request<CloudDatabases>('GET', `/cloud/projects/${project}/databases`);
  database = (project: string, id: string) =>
    this.request<CloudDatabase>(
      'GET',
      `/cloud/projects/${project}/databases/${encodeURIComponent(id)}`,
    );
  createDatabase = (project: string, name: string) =>
    this.request<CloudDatabaseSecret>('POST', `/cloud/projects/${project}/databases`, { name });
  resetDatabasePassword = (project: string, id: string) =>
    this.request<CloudDatabaseSecret>(
      'POST',
      `/cloud/projects/${project}/databases/${encodeURIComponent(id)}/password`,
    );
  deleteDatabase = (project: string, id: string) =>
    this.request<void>('DELETE', `/cloud/projects/${project}/databases/${encodeURIComponent(id)}`);
  buckets = (project: string) =>
    this.request<CloudBuckets>('GET', `/cloud/projects/${project}/buckets`);
  createBucket = (project: string, name: string) =>
    this.request<CloudBucket>('POST', `/cloud/projects/${project}/buckets`, { name });
  updateBucket = (
    project: string,
    id: string,
    change: { public?: boolean; cors?: CorsInput | null },
  ) =>
    this.request<CloudBucket>(
      'PATCH',
      `/cloud/projects/${project}/buckets/${encodeURIComponent(id)}`,
      change,
    );
  deleteBucket = (project: string, id: string) =>
    this.request<void>('DELETE', `/cloud/projects/${project}/buckets/${encodeURIComponent(id)}`);
  createBucketKey = (project: string, bucket: string, name: string, write: boolean) =>
    this.request<CloudBucketKeySecret>(
      'POST',
      `/cloud/projects/${project}/buckets/${encodeURIComponent(bucket)}/keys`,
      { name, write },
    );
  deleteBucketKey = (project: string, bucket: string, key: string) =>
    this.request<void>(
      'DELETE',
      `/cloud/projects/${project}/buckets/${encodeURIComponent(bucket)}/keys/${encodeURIComponent(key)}`,
    );
  monitors = (team: string) =>
    this.request<{ items: Monitor[] }>('GET', `/cloud/teams/${encodeURIComponent(team)}/monitors`);
  setMonitorEnabled = (id: string, enabled: boolean) =>
    this.request<Monitor>('PATCH', `/cloud/monitors/${encodeURIComponent(id)}`, { enabled });
  checkConfig = (teamSlug: string, config: string) => {
    // Multipart text fields (no file part), like the deployment upload.
    const form = new FormData();
    form.set('teamSlug', teamSlug);
    form.set('config', config);
    return this.request<ConfigCheck>('POST', '/cloud/config/check', form);
  };
  // A client project's routes: the token is the project's release key, not a person's.
  clientBrief = () => this.request<ClientBrief>('GET', '/brief');
  createClientDraft = (draft: ClientDraft) => this.request<unknown>('POST', '/drafts', draft);
  clientTasks = (open: boolean) =>
    this.request<ClientTask[]>('GET', open ? '/tasks?status=open' : '/tasks');
  createClientTask = (title: string, description?: string) =>
    this.request<ClientTask>('POST', '/tasks', { title, description });
  setClientTaskStatus = (id: string, status: ClientTask['status']) =>
    this.request<ClientTask>('PATCH', `/tasks/${encodeURIComponent(id)}`, { status });
  startDevice = (clientName: string, locale: string) =>
    this.request<DeviceStart>('POST', `/cloud/cli/device?locale=${locale}`, { clientName });
  pollDevice = (deviceCode: string) =>
    this.request<DevicePoll>('POST', '/cloud/cli/device/token', { deviceCode });

  async deploy(
    project: string,
    bundle: string,
    fields: {
      target: 'preview' | 'production';
      message?: string;
      commit?: string;
      branch?: string;
      /** The text of the folder's `codeqlick.json` (redirects, rewrites, headers). */
      config?: string;
    },
  ): Promise<Deployment> {
    const form = new FormData();
    form.set('target', fields.target);
    if (fields.message) form.set('message', fields.message.slice(0, 200));
    if (fields.commit) form.set('commit', fields.commit);
    if (fields.branch) form.set('branch', fields.branch.slice(0, 100));
    if (fields.config !== undefined) form.set('config', fields.config);
    form.set('bundle', await openAsBlob(bundle, { type: 'application/gzip' }), 'site.tar.gz');
    return this.request<Deployment>('POST', `/cloud/projects/${project}/deployments`, form);
  }
}
