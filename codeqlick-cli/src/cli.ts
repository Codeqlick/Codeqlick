#!/usr/bin/env node
import { execFile, spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import {
  Api,
  ApiError,
  type AnalyticsPeriod,
  type AnalyticsRow,
  type ApiFieldError,
  type Build,
  type ConfigCheck,
  type BuildStatus,
  type CloudBucket,
  type CloudBuckets,
  type CloudDatabase,
  type DeployHook,
  type DetectNote,
  type DetectedSettings,
  type Deployment,
  type EnvImportResult,
  type DeploymentComparison,
  type DeploymentFiles,
  type Framework,
  type GitSettings,
  type Monitor,
  type Project,
  type Protection,
  type ProtectionBypass,
  type ProtectionDays,
  type ProtectionMode,
  formatApiError,
  formatConfigErrors,
} from './api.ts';
import { client } from './client.ts';
import {
  DEFAULT_API,
  ProjectFileError,
  configPath,
  forgetConfig,
  hasRules,
  parseProjectText,
  readConfig,
  readProjectFile,
  readProjectText,
  saveConfig,
  writeProjectFile,
  PROJECT_FILE,
} from './config.ts';
import { archivePath, downloadFailure, exists, logPath, saveArchive } from './download.ts';
import { collect, pack } from './pack.ts';
import {
  CommandError,
  bucketTable,
  columns,
  confirm,
  corsLines,
  databaseTable,
  findExecutable,
  keyTable,
  parseCors,
  pickByRef,
  pickKey,
  psqlInvocation,
} from './storage.ts';
import { VERSION } from './version.ts';

const run = promisify(execFile);
const tty = process.stdout.isTTY;
const paint = (code: number) => (text: string) => (tty ? `\x1b[${code}m${text}\x1b[0m` : text);
const bold = paint(1);
const dim = paint(2);
const green = paint(32);
const pink = paint(35);

class UsageError extends Error {}

const HELP = `${bold('codeqlick')} ${VERSION} — deploy static sites with Codeqlick

Usage: codeqlick <command> [options]

Commands:
  login [--token <cqk_…>]   Sign in (approve it in the browser), or save a token
  logout                    Forget the saved token
  whoami                    Your account and teams
  init                      Link this folder to a project (writes ${PROJECT_FILE})
  deploy [folder]           Upload a built folder as a new deployment
      --prod                  publish it (otherwise it's a preview)
      -m, --message <text>    shown in the console
      --url-only              print only the deployment's URL (for scripts)
  deployments               The project's deployments, newest first
  promote <id>              Publish an earlier deployment (its id or short id)
  rollback                  Publish the deployment before the current one
  download [id]             Save a deployment's files as <project>-<id>.tar.gz (production
                            by default); unpack it with tar -xzf
      -o, --out <file>        where to save it
      --force                 overwrite an existing file
                            (this locks production: builds from Git deploy as previews)
  unlock                    Let production builds go live again after a rollback (admins)
  files <id>                What a deployment contains: each file's size and path
  diff <id> [other]         Compare a deployment with production (or another deployment)
      --json                  (files, diff, unlock) print the API's answer
  domains [add|check|rm <domain>]   The project's own domains
  audit <url>               Run the website check (speed, mobile, Google, security)
      --min-score <n>         exit 1 below this score (0-100)
      --fail-on <fail|warn>   exit 1 when a check has that result or worse
      --json                  print the report as JSON
  config check              Check this folder's ${PROJECT_FILE} (redirects, rewrites, headers)
      --json                  print the API's answer
  open                      Open the published site

Builds from Git:
  git                       The connected repository and build settings
  git connect <owner/repo>  Connect a repository (install the GitHub app in the console first);
                            build, output and Node are suggested from the repository unless given
                            (not when the project is already connected to that repository)
      --branch <name>         production branch (the repository's default)
      --root <dir> --install <cmd> --build <cmd> --output <dir> --node <20|22|24>
  git disconnect            Stop building from Git
  env                       Environment variables (names only: values can't be read back)
  env add <KEY> [value]     Save one (no value: read from stdin, or asked without echo)
      --production --preview  where it applies (both when neither is given)
      --branch <name>         only previews of that Git branch (implies --preview)
  env import <file>         Add the variables of a .env file ("-" reads stdin), all or nothing
      --production --preview  where they apply (both when neither is given)
      --overwrite             replace the ones that exist (otherwise they're skipped)
  env rm <KEY> [--branch <name>]   Delete one (the branch's, or the general one)
  hooks                     Deploy hooks: secret URLs a CMS calls to rebuild a branch
  hooks add <name> [--branch <name>]   Make one (the production branch by default); its URL is shown once
  hooks rm <id or name>     Delete one: its URL stops working at once
  builds                    The latest builds
  builds start [--branch <name>] [--no-cache]
                            Build the branch's latest commit and follow the log;
                            --no-cache skips the dependency cache
  builds cancel <number>    Cancel a queued or running build
  logs [number]             A build's log (the latest by default), followed while it runs
      -o, --out <file>        save the whole log to a file instead (--force overwrites one)
      --json                  (git, env, hooks, builds) print the API's answer

Monitors (the team's, no linked project needed; --team or CODEQLICK_TEAM):
  monitors                  The team's monitors: state, time in it and last check
  monitors pause <id|name>  Stop checking one (no alerts); its id or exact name
  monitors resume <id|name> Check it again (its state is UNKNOWN until the next check)
      --json                  (monitors) print the API's answer

Analytics and key-value store:
  analytics                 Visitors, page views, top pages and sources
      --period <24h|7d|30d|90d|365d>   (7d by default)
  kv [ls] [prefix]          The project's keys
  kv get <key>              A key's value (JSON)
  kv set <key> <value>      Save a value: JSON, or text when it isn't ("-" reads stdin)
      --ttl <seconds>         expire it
  kv rm <key>               Delete a key
  kv incr <key> [--by <n>]  Add to a counter atomically (starts at 0)
      --json                  (analytics, kv) print the API's answer

Password protection:
  protect                   Which addresses ask visitors for a password
  protect previews|all      Ask for it on the deployments' addresses, or on every one
      --days <1|7|30>         how long access lasts once it's entered
                              (the password is asked without echo, or read from stdin;
                              empty keeps the current one)
  protect off               Every address is public again
  protect bypass            Make (or replace) the project's bypass token for automation
                              (CI tests, link checkers): the token goes to standard output
                              once, the rest to standard error; send it as
                              X-Codeqlick-Bypass: <token>
      --revoke                remove the bypass token
      --json                  (protect) print the API's answer

Databases (PostgreSQL) and storage (S3 buckets), by id or exact name:
  db                        The project's databases: size, read-only, connection string
  db create <name>          Make one; its URL with the password is shown once
  db url <name>             Reset the password and print the new URL (asks first)
  db rm <name>              Delete it and all its data (asks first)
  db psql <name>            Open the local psql on it (psql asks for the password)
      --reset                 reset the password first and hand it to psql (asks first)
  buckets                   The project's buckets: usage, public address, CORS, keys
  buckets create <name>     Make one (3-63 lowercase letters, digits and dashes)
  buckets rm <bucket>       Delete an empty bucket and its keys (asks first)
  buckets keys <bucket>     Its access keys
  buckets key create <bucket> [--name <name>] [--write]
                            Make a key (read-only unless --write; named "cli" by default);
                            the secret is shown once
  buckets key rm <bucket> <key>   Delete a key: its id, access key id or name (asks first)
  buckets public <bucket> on|off  Anyone can read its files (on asks first) / private again
  buckets cors <bucket>     Its CORS rule
  buckets cors <bucket> set <origin...> [--methods GET,HEAD,PUT] [--headers a,b]
                            [--max-age <seconds>]   Replace the CORS rule
  buckets cors <bucket> clear     Remove the CORS rule
      -y, --yes               don't ask (needed without a terminal, as in CI)
      --json                  (db, buckets) print the API's answer

Client projects of the Codeqlick studio (no sign-in: the project's release key goes in
CODEQLICK_RELEASE_KEY, never on the command line):
  client brief              The client's brief as Markdown (--json: the API's answer)
  client draft <title> [since-ref]
                            Send the commits since a ref (the latest tag by default) as a draft
                            update for the team to review. CODEQLICK_VERSION with
                            CODEQLICK_ENVIRONMENT (STAGING or PRODUCTION) makes it a release,
                            CODEQLICK_URL says where to try it; DRY_RUN=1 only prints it
  client tasks [list|all]   The open tasks (the default), or every one
  client tasks show <id>    One task with its details, as JSON
  client tasks start|done <id>   Change its status (done resolves the request it came from)
  client tasks add <title> [details]   Add a task

Redirects, rewrites and headers: add them to ${PROJECT_FILE} (cleanUrls, trailingSlash,
redirects, rewrites, headers); \`deploy\` sends them, \`config check\` validates them.

Options:
  --team <slug>  --project <slug>   Override ${PROJECT_FILE} (or CODEQLICK_TEAM, CODEQLICK_PROJECT)
  -h, --help     -v, --version

Environment: CODEQLICK_TOKEN (CI), CODEQLICK_API_URL. Docs: https://codeqlick.com/en/docs`;

interface Options {
  team?: string;
  project?: string;
  prod?: boolean;
  message?: string;
  token?: string;
  'url-only'?: boolean;
  'min-score'?: string;
  'fail-on'?: string;
  json?: boolean;
  revoke?: boolean;
  branch?: string;
  'no-cache'?: boolean;
  root?: string;
  install?: string;
  build?: string;
  output?: string;
  node?: string;
  production?: boolean;
  preview?: boolean;
  overwrite?: boolean;
  period?: string;
  ttl?: string;
  by?: string;
  days?: string;
  out?: string;
  force?: boolean;
  yes?: boolean;
  reset?: boolean;
  name?: string;
  write?: boolean;
  methods?: string;
  headers?: string;
  'max-age'?: string;
}

async function context() {
  const stored = await readConfig();
  const apiUrl = (process.env.CODEQLICK_API_URL || stored.apiUrl || DEFAULT_API).replace(
    /\/+$/,
    '',
  );
  const token = process.env.CODEQLICK_TOKEN || stored.token;
  return { apiUrl, token, api: new Api(apiUrl, token) };
}

async function signedIn() {
  const ctx = await context();
  if (!ctx.token)
    throw new UsageError('Not signed in: run `codeqlick login` (or set CODEQLICK_TOKEN).');
  return ctx;
}

/** The project to act on: flags, then the environment, then codeqlick.json. */
async function target(api: Api, options: Options): Promise<Project> {
  const file = await readProjectFile();
  const team = options.team ?? process.env.CODEQLICK_TEAM ?? file.team;
  const slug = options.project ?? process.env.CODEQLICK_PROJECT ?? file.project;
  if (!team || !slug) {
    throw new UsageError(`No project: run \`codeqlick init\`, or pass --team and --project.`);
  }
  const project = (await api.projects(team)).find((p) => p.slug === slug);
  if (!project) throw new UsageError(`There is no project "${slug}" in the team "${team}".`);
  return project;
}

function openBrowser(url: string): void {
  const command =
    process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  try {
    const child = spawn(command, args, { stdio: 'ignore', detached: true });
    child.on('error', () => undefined);
    child.unref();
  } catch {
    // No browser here: the URL is printed.
  }
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

function bytes(value: number): string {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

async function ask(question: string, fallback = ''): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (
      await rl.question(`${question}${fallback ? dim(` (${fallback})`) : ''}: `)
    ).trim();
    return answer || fallback;
  } finally {
    rl.close();
  }
}

const slugify = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');

// ── Commands ──────────────────────────────────────────────────────────────────────────────────

async function login(options: Options): Promise<void> {
  const { apiUrl } = await context();
  if (options.token) {
    const me = await new Api(apiUrl, options.token).me();
    await saveConfig({ ...(await readConfig()), token: options.token });
    console.log(`${green('✓')} Signed in as ${bold(me.user.email)} with a token.`);
    return;
  }
  const api = new Api(apiUrl);
  const machine =
    hostname()
      .replace(/[^\p{L}\p{N} ._@()-]/gu, '')
      .slice(0, 60) || 'terminal';
  const locale = (process.env.LANG ?? '').startsWith('es') ? 'es' : 'en';
  const start = await api.startDevice(machine, locale);
  console.log(`Your code: ${bold(pink(start.userCode))}`);
  console.log(`Approve it at ${start.verificationUriComplete}`);
  openBrowser(start.verificationUriComplete);
  const deadline = Date.now() + start.expiresIn * 1000;
  while (Date.now() < deadline) {
    await sleep(start.interval * 1000);
    let result;
    try {
      result = await api.pollDevice(start.deviceCode);
    } catch (error) {
      if (error instanceof ApiError && error.status === 429) continue;
      throw error;
    }
    if (result.status === 'approved') {
      await saveConfig({ ...(await readConfig()), token: result.token });
      console.log(
        `${green('✓')} Signed in as ${bold(result.user.email)}. Token saved in ${dim(configPath())}`,
      );
      return;
    }
    if (result.status === 'denied') throw new UsageError('The sign-in was denied.');
    if (result.status === 'expired') break;
  }
  throw new UsageError('The code expired: run `codeqlick login` again.');
}

async function logout(): Promise<void> {
  await forgetConfig();
  console.log(
    `${green('✓')} Signed out (the token is still valid until you revoke it in the console).`,
  );
}

async function whoami(): Promise<void> {
  const { api } = await signedIn();
  const me = await api.me();
  console.log(
    `${bold(me.user.name)} <${me.user.email}>${me.token ? dim(` · token "${me.token.name}"`) : ''}`,
  );
  for (const team of me.teams)
    console.log(`  ${team.slug}  ${dim(`${team.name} · ${team.role.toLowerCase()}`)}`);
  if (me.teams.length === 0)
    console.log(dim('  No teams yet: create one at https://codeqlick.com/en/console'));
}

async function init(): Promise<void> {
  const { api } = await signedIn();
  // Fail before asking anything when the file can't be kept (it is never overwritten).
  const existing = await readProjectText();
  if (existing !== null && existing.trim() !== '') parseProjectText(existing);
  const me = await api.me();
  if (me.teams.length === 0)
    throw new UsageError('Create a team first at https://codeqlick.com/en/console');
  const file = await readProjectFile();
  me.teams.forEach((team, index) => console.log(`  ${index + 1}. ${team.slug} ${dim(team.name)}`));
  const pick = await ask('Team', file.team ?? me.teams[0]?.slug);
  const team = me.teams.find((t, index) => t.slug === pick || String(index + 1) === pick);
  if (!team) throw new UsageError(`Unknown team "${pick}".`);
  const projects = await api.projects(team.slug);
  projects.forEach((project, index) =>
    console.log(`  ${index + 1}. ${project.slug} ${dim(project.url)}`),
  );
  console.log(`  n. ${dim('a new project')}`);
  const choice = await ask('Project', file.project ?? (projects.length ? '1' : 'n'));
  let project = projects.find((p, index) => p.slug === choice || String(index + 1) === choice);
  if (!project) {
    const name = await ask('Name of the new project', choice === 'n' ? '' : choice);
    if (!name) throw new UsageError('A project needs a name.');
    const slug = await ask('Address', slugify(name));
    project = await api.createProject(team.slug, name, slug);
    console.log(`${green('✓')} Created ${project.url}`);
  }
  const dir = await ask('Folder to deploy', file.dir ?? 'dist');
  await writeProjectFile({ team: team.slug, project: project.slug, dir });
  console.log(
    `${green('✓')} Linked to ${bold(project.slug)}. Saved in ${PROJECT_FILE}: commit it.`,
  );
}

/** The commit and branch, from GitHub Actions or git, when there are any. */
async function gitInfo(): Promise<{ commit?: string; branch?: string }> {
  if (process.env.GITHUB_SHA) {
    return {
      commit: process.env.GITHUB_SHA,
      branch: process.env.GITHUB_HEAD_REF || process.env.GITHUB_REF_NAME,
    };
  }
  try {
    const commit = (await run('git', ['rev-parse', 'HEAD'])).stdout.trim();
    const branch = (await run('git', ['rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim();
    return { commit, branch: branch === 'HEAD' ? undefined : branch };
  } catch {
    return {};
  }
}

async function deploy(folder: string | undefined, options: Options): Promise<void> {
  const { api } = await signedIn();
  const file = await readProjectFile();
  // The rules of the folder the command runs in (not of the deployed one); a file with only the
  // link keys isn't sent, so it can't hide a ${PROJECT_FILE} inside the bundle.
  const text = await readProjectText();
  const config = text !== null && hasRules(text) ? text : undefined;
  const root = resolve(folder ?? file.dir ?? 'dist');
  if (!(await stat(root).catch(() => null))?.isDirectory()) {
    throw new UsageError(`${root} isn't a folder: build your site first, or pass the folder.`);
  }
  const project = await target(api, options);
  const files = await collect(root);
  if (!files.some((f) => f.path === 'index.html')) {
    throw new UsageError(`There's no index.html in ${root}.`);
  }
  const work = await mkdtemp(join(tmpdir(), 'codeqlick-'));
  try {
    const bundle = join(work, 'site.tar.gz');
    const size = await pack(files, bundle);
    const total = files.reduce((sum, f) => sum + f.size, 0);
    const quiet = options['url-only'] === true;
    if (!quiet) {
      console.log(
        `Uploading ${files.length} files (${bytes(total)}, ${bytes(size)} compressed) to ${bold(project.slug)}…`,
      );
    }
    const { commit, branch } = await gitInfo();
    const deployment = await api.deploy(project.id, bundle, {
      target: options.prod ? 'production' : 'preview',
      message: options.message,
      commit: commit && /^[0-9a-f]{4,40}$/i.test(commit) ? commit : undefined,
      branch,
      config,
    });
    if (quiet) {
      console.log(deployment.url);
      warnProtected(project.protection, { preview: true, production: false });
      return;
    }
    console.log(`${green('✓')} Deployment ${bold(deployment.shortId)}: ${deployment.url}`);
    if (deployment.isProduction) console.log(`${green('✓')} Published: ${bold(project.url)}`);
    else console.log(dim(`  A preview. Publish it with: codeqlick promote ${deployment.shortId}`));
    warnProtected(project.protection, { preview: true, production: deployment.isProduction });
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

async function allDeployments(api: Api, project: string): Promise<Deployment[]> {
  return (await api.deployments(project)).items;
}

async function deployments(options: Options): Promise<void> {
  const { api } = await signedIn();
  const project = await target(api, options);
  const list = await allDeployments(api, project.id);
  if (list.length === 0) console.log(dim('No deployments yet.'));
  for (const d of list) {
    const tag = d.isProduction ? green('published') : dim('preview  ');
    const when = new Date(d.createdAt).toLocaleString();
    console.log(`${bold(d.shortId)}  ${tag}  ${when}  ${d.message ?? ''}`.trimEnd());
  }
}

/** A deployment given by its id or short id, among the project's last 50. */
function findDeployment(list: Deployment[], id: string): Deployment {
  const found = list.find((d) => d.shortId === id || d.id === id);
  if (!found) throw new UsageError(`No deployment "${id}" among the last 50.`);
  return found;
}

async function promote(id: string | undefined, options: Options): Promise<void> {
  if (!id)
    throw new UsageError(
      'Which deployment? `codeqlick promote <id>` (see `codeqlick deployments`).',
    );
  const { api } = await signedIn();
  const project = await target(api, options);
  const found = findDeployment(await allDeployments(api, project.id), id);
  const updated = await api.promote(project.id, found.id);
  console.log(`${green('✓')} ${bold(found.shortId)} is published: ${project.url}`);
  const note = lockNote(project, updated);
  if (note) console.log(dim(note));
}

async function rollback(options: Options): Promise<void> {
  const { api } = await signedIn();
  const project = await target(api, options);
  const list = await allDeployments(api, project.id);
  const current = list.findIndex((d) => d.isProduction);
  const older = current === -1 ? [] : list.slice(current + 1);
  const previous = older.find((d) => d.target === 'production') ?? older[0];
  if (!previous) throw new UsageError('There is no earlier deployment to go back to.');
  const updated = await api.promote(project.id, previous.id);
  console.log(`${green('✓')} Back to ${bold(previous.shortId)}: ${project.url}`);
  const note = lockNote(project, updated);
  if (note) console.log(dim(note));
}

/** What `rollback` and `promote` add, from the project's lock before and after the call. */
export function lockNote(
  before: Pick<Project, 'productionLock'>,
  after: Pick<Project, 'productionLock'>,
): string | null {
  if (!after.productionLock) return null;
  return `Production is ${before.productionLock ? 'still' : 'now'} locked: builds from Git deploy as previews until you publish with \`codeqlick deploy --prod\`, promote a newer deployment, or run \`codeqlick unlock\`.`;
}

/** What `unlock` says, from whether the project was locked before the call. */
export function unlockMessage(wasLocked: boolean): string {
  return wasLocked
    ? 'Production unlocked: the next production build goes live.'
    : "Production wasn't locked.";
}

async function unlock(options: Options): Promise<void> {
  const { api } = await signedIn();
  const project = await target(api, options);
  let updated: Project;
  try {
    updated = await api.unlockProduction(project.id);
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) {
      throw new UsageError(`Only the team's admins can unlock production of ${project.slug}.`);
    }
    throw error;
  }
  if (options.json) return console.log(JSON.stringify(updated, null, 2));
  const wasLocked = Boolean(project.productionLock);
  console.log(`${wasLocked ? green('✓') + ' ' : ''}${unlockMessage(wasLocked)}`);
}

async function download(id: string | undefined, options: Options): Promise<void> {
  const { api } = await signedIn();
  const project = await target(api, options);
  let found: Deployment | null | undefined;
  if (id) {
    found = (await allDeployments(api, project.id)).find((d) => d.shortId === id || d.id === id);
    if (!found) throw new UsageError(`No deployment "${id}" among the last 50.`);
  } else {
    found = project.production;
    if (!found) {
      throw new UsageError(
        'The project has nothing published: pass a deployment (see `codeqlick deployments`).',
      );
    }
  }
  const file = archivePath(options.out, project.slug, found.shortId);
  if (!options.force && (await exists(file))) {
    throw new UsageError(`${file} already exists: pass --force to overwrite it.`);
  }
  const body = await api.archive(project.id, found.id);
  let size: number;
  try {
    size = await saveArchive(body, file);
  } catch (error) {
    throw downloadFailure(error, file);
  }
  const shown = relative(process.cwd(), file) || file;
  console.log(`${green('✓')} ${bold(found.shortId)} saved to ${shown} (${bytes(size)})`);
  console.log(dim(`  Unpack it with: tar -xzf ${shown}`));
}

/** `size  path` lines, sizes right-aligned, what the API left out (it lists 10,000), the total. */
export function filesLines(listing: DeploymentFiles): string[] {
  if (listing.items.length === 0) return ['No files.'];
  const sizes = listing.items.map((f) => bytes(f.size));
  const width = Math.max(...sizes.map((s) => s.length));
  const more = listing.count - listing.items.length;
  return [
    ...listing.items.map((f, i) => `${sizes[i]!.padStart(width)}  ${f.path}`),
    ...(more > 0
      ? [
          `… ${more.toLocaleString('en-US')} more ${more === 1 ? 'file' : 'files'} not listed (first ${listing.items.length.toLocaleString('en-US')} shown)`,
        ]
      : []),
    `${listing.count.toLocaleString('en-US')} ${listing.count === 1 ? 'file' : 'files'}, ${bytes(listing.totalBytes)}`,
  ];
}

/** `+ path`, `- path` and `~ path (old → new)` lines, grouped, then the counts. */
export function diffLines(comparison: DeploymentComparison): string[] {
  const { added, removed, changed, unchanged } = comparison;
  return [
    ...added.map((f) => `+ ${f.path}`),
    ...removed.map((f) => `- ${f.path}`),
    ...changed.map((f) => `~ ${f.path} (${bytes(f.previousSize)} → ${bytes(f.size)})`),
    `${added.length} added, ${removed.length} removed, ${changed.length} changed, ${unchanged} unchanged`,
  ];
}

/** Turns the API's 404 and 409 into messages that say what to do. */
function filesError(error: unknown, project: Project, gone: string): never {
  if (error instanceof ApiError && error.status === 404) throw new UsageError(gone);
  if (error instanceof ApiError && error.status === 409) {
    throw new UsageError(
      `${project.slug} has nothing published to compare with: pass another deployment.`,
    );
  }
  throw error;
}

async function files(id: string | undefined, options: Options): Promise<void> {
  if (!id)
    throw new UsageError('Which deployment? `codeqlick files <id>` (see `codeqlick deployments`).');
  const { api } = await signedIn();
  const project = await target(api, options);
  const found = findDeployment(await allDeployments(api, project.id), id);
  const listing = await api
    .files(project.id, found.id)
    .catch((error: unknown) =>
      filesError(
        error,
        project,
        `The files of ${found.shortId} aren't available: it was deleted, or they're gone.`,
      ),
    );
  if (options.json) return console.log(JSON.stringify(listing, null, 2));
  for (const line of filesLines(listing)) console.log(line);
}

async function diff(id: string | undefined, other: string | undefined, options: Options) {
  if (!id)
    throw new UsageError(
      'Which deployment? `codeqlick diff <id> [other]` (see `codeqlick deployments`).',
    );
  const { api } = await signedIn();
  const project = await target(api, options);
  const list = await allDeployments(api, project.id);
  const found = findDeployment(list, id);
  const against = !other || other === 'production' ? null : findDeployment(list, other);
  const comparison = await api
    .compare(project.id, found.id, against?.id ?? 'production')
    .catch((error: unknown) =>
      filesError(
        error,
        project,
        `The files of ${found.shortId} or of ${against ? against.shortId : 'the production deployment'} aren't available: one of them was deleted, or its files are gone.`,
      ),
    );
  if (options.json) return console.log(JSON.stringify(comparison, null, 2));
  const withShort =
    against?.shortId ?? list.find((d) => d.id === comparison.withId)?.shortId ?? comparison.withId;
  console.log(
    dim(
      `${found.shortId} (${bytes(comparison.totalBytes)}) against ${against ? '' : 'production, '}${withShort} (${bytes(comparison.withTotalBytes)})`,
    ),
  );
  const paintLine = (line: string) =>
    line.startsWith('+ ') ? green(line) : line.startsWith('- ') ? pink(line) : line;
  for (const line of diffLines(comparison)) console.log(paintLine(line));
}

async function domains(
  action: string | undefined,
  name: string | undefined,
  options: Options,
): Promise<void> {
  const { api } = await signedIn();
  const project = await target(api, options);
  const show = (d: {
    name: string;
    state: string;
    dns: Array<{ type: string; name: string; value: string; ok: boolean }>;
    lastError: string | null;
  }) => {
    console.log(`${bold(d.name)}  ${d.state === 'LIVE' ? green('live') : d.state.toLowerCase()}`);
    if (d.state !== 'LIVE') {
      for (const r of d.dns)
        console.log(`  ${r.ok ? green('✓') : '·'} ${r.type.padEnd(5)} ${r.name}  ${r.value}`);
      if (d.lastError) console.log(dim(`  ${d.lastError}`));
    }
  };
  if (!action || action === 'ls' || action === 'list') {
    const list = await api.domains(project.id);
    if (list.length === 0) console.log(dim('No domains yet: codeqlick domains add <domain>'));
    list.forEach(show);
    return;
  }
  if (!name) throw new UsageError(`Which domain? codeqlick domains ${action} <domain>`);
  const domain = name.toLowerCase();
  if (action === 'add') {
    show(await api.addDomain(project.id, domain));
    return;
  }
  const found = (await api.domains(project.id)).find((d) => d.name === domain);
  if (!found) throw new UsageError(`${domain} isn't a domain of ${project.slug}.`);
  if (action === 'check') show(await api.checkDomain(project.id, found.id));
  else if (action === 'rm' || action === 'remove') {
    await api.removeDomain(project.id, found.id);
    console.log(`${green('✓')} Removed ${domain}`);
  } else throw new UsageError(`Unknown action "${action}": add, check or rm.`);
}

/** The team a command acts for: the flag, the environment, codeqlick.json, or the only one. */
async function teamOf(api: Api, options: Options): Promise<string> {
  const file = await readProjectFile();
  const team = options.team ?? process.env.CODEQLICK_TEAM ?? file.team;
  if (team) return team;
  const teams = (await api.me()).teams;
  if (teams.length === 1) return teams[0]!.slug;
  throw new UsageError('Which team? Pass --team <slug> (or set CODEQLICK_TEAM).');
}

async function audit(url: string | undefined, options: Options): Promise<number> {
  if (!url || !/^https?:\/\//i.test(url))
    throw new UsageError('Which address? codeqlick audit https://…');
  const minScore = options['min-score'] === undefined ? null : Number(options['min-score']);
  if (minScore !== null && !(Number.isInteger(minScore) && minScore >= 0 && minScore <= 100)) {
    throw new UsageError('--min-score must be a whole number from 0 to 100.');
  }
  const failOn = options['fail-on'];
  if (failOn !== undefined && failOn !== 'fail' && failOn !== 'warn') {
    throw new UsageError('--fail-on must be fail or warn.');
  }
  const { api } = await signedIn();
  const locale = (process.env.LANG ?? '').startsWith('es') ? 'es' : 'en';
  const report = await api.audit(await teamOf(api, options), url, locale);
  const checks = report.categories.flatMap((c) => c.checks);
  const failed =
    (minScore !== null && report.score < minScore) ||
    (failOn === 'fail' && checks.some((c) => c.status === 'fail')) ||
    (failOn === 'warn' && checks.some((c) => c.status !== 'pass'));
  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
    return failed ? 1 : 0;
  }
  const paintScore = report.score >= 90 ? green : report.score >= 50 ? (s: string) => s : pink;
  console.log(`${bold(paintScore(`${report.score}/100`))}  ${report.finalUrl}`);
  console.log(dim(report.categories.map((c) => `${c.name} ${c.score}`).join(' · ')));
  for (const check of checks.filter((c) => c.status !== 'pass')) {
    console.log(`${check.status === 'fail' ? pink('✗') : '!'} ${check.title}`);
    console.log(dim(`  ${check.advice}`));
  }
  if (failed) {
    console.error(
      minScore !== null && report.score < minScore
        ? `The score ${report.score} is under ${minScore}.`
        : `There are checks that ${failOn === 'warn' ? "didn't pass" : 'failed'}.`,
    );
  }
  return failed ? 1 : 0;
}

/** `config check`: validates the folder's codeqlick.json with the API; exit 1 on any problem. */
async function configCommand(action: string | undefined, options: Options): Promise<number> {
  if (action !== 'check') throw new UsageError('Usage: codeqlick config check [--json]');
  const { api } = await signedIn();
  const text = await readProjectText();
  if (text === null) throw new UsageError(`There's no ${PROJECT_FILE} in this folder.`);
  const result = await api.checkConfig(await teamOf(api, options), text);
  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return result.ok ? 0 : 1;
  }
  console.log(configCheckText(result));
  return result.ok ? 0 : 1;
}

/** The lines `config check` prints: the summary, or each problem with its path. */
export function configCheckText(result: ConfigCheck): string {
  if (!result.ok) {
    const count = result.errors.length;
    return [
      `${PROJECT_FILE} has ${count} ${count === 1 ? 'problem' : 'problems'}:`,
      ...formatConfigErrors(result.errors),
    ].join('\n');
  }
  const { redirects, rewrites, headers, cleanUrls, trailingSlash } = result.summary;
  const parts = [
    `${redirects} ${redirects === 1 ? 'redirect' : 'redirects'}`,
    `${rewrites} ${rewrites === 1 ? 'rewrite' : 'rewrites'}`,
    `${headers} header ${headers === 1 ? 'rule' : 'rules'}`,
  ];
  if (cleanUrls === false) parts.push('cleanUrls off');
  if (trailingSlash !== null && trailingSlash !== undefined)
    parts.push(`trailingSlash ${trailingSlash}`);
  return `${green('✓')} ok: ${parts.join(', ')}`;
}

async function openSite(options: Options): Promise<void> {
  const { api } = await signedIn();
  const project = await target(api, options);
  console.log(project.url);
  openBrowser(project.url);
}

// ── Builds from Git ───────────────────────────────────────────────────────────────────────────

const CONSOLE = 'https://codeqlick.com';
const ENV_KEY = /^[A-Z_][A-Z0-9_]{0,63}$/;

function showGit(settings: GitSettings): void {
  if (!settings.repo) {
    console.log(dim('Not connected to a repository: codeqlick git connect <owner/repo>'));
    return;
  }
  console.log(`${bold(settings.repo)}  ${dim(`production: ${settings.branch}`)}`);
  const rows: Array<[string, string]> = [
    ['root', settings.rootDir || '.'],
    ['install', settings.installCommand],
    ['build', settings.buildCommand],
    ['output', settings.outputDir],
    ['node', settings.nodeVersion],
    [
      'previews',
      `${settings.buildBranches ? 'branches' : ''}${settings.buildBranches && settings.buildPullRequests ? ', ' : ''}${settings.buildPullRequests ? 'pull requests' : ''}` ||
        'off',
    ],
  ];
  if (settings.previewChecks) rows.push(['check previews', 'website check on each pull request']);
  for (const [name, value] of rows) console.log(`  ${dim(name.padEnd(16))}${value}`);
}

const FRAMEWORKS: Record<Framework, string> = {
  astro: 'Astro',
  docusaurus: 'Docusaurus',
  gatsby: 'Gatsby',
  next: 'Next.js',
  nuxt: 'Nuxt',
  sveltekit: 'SvelteKit',
  eleventy: 'Eleventy',
  cra: 'Create React App',
  vite: 'Vite',
};

const DETECT_NOTES: Record<DetectNote, string> = {
  'next-not-static': "Next.js needs output: 'export' in next.config to be served as static files.",
  'sveltekit-no-static-adapter': 'SvelteKit needs @sveltejs/adapter-static.',
  'node-unsupported':
    "The repository asks for a Node version Codeqlick doesn't offer: check --node.",
  'no-package-json':
    'No package.json in this folder: pick the right root folder (--root), or use codeqlick deploy for a site that needs no build.',
};

/** The build settings to send: each option given wins over the suggestion (architecture 4.13). */
export function withSuggestion(
  options: { build?: string; output?: string; node?: string },
  suggestion: DetectedSettings | null,
): { buildCommand?: string; outputDir?: string; nodeVersion?: string } {
  return {
    buildCommand: options.build ?? suggestion?.buildCommand,
    outputDir: options.output ?? suggestion?.outputDir,
    nodeVersion: options.node ?? suggestion?.nodeVersion,
  };
}

/**
 * Whether a suggestion may fill the options not given: only while the project isn't connected, or
 * when it moves to another repository. A project's saved settings for its own repository stay.
 */
export function suggestionApplies(current: Pick<GitSettings, 'repoId'>, repoId: number): boolean {
  return current.repoId === null || current.repoId !== repoId;
}

/** The warning when the suggestion can't be had: the API then keeps what the project has. */
export function detectFailed(current: Pick<GitSettings, 'repoId'>, error: Error): string {
  const kept = current.repoId === null ? 'keeping the defaults' : 'keeping the current settings';
  return `Couldn't suggest build settings (${error.message}): ${kept}.`;
}

/** What the suggestion found, then its notes, one line each. */
export function detectSummary(suggestion: DetectedSettings): string[] {
  const from = suggestion.nodeFrom === 'engines' ? 'engines in package.json' : suggestion.nodeFrom;
  const settings = `build "${suggestion.buildCommand}", output ${suggestion.outputDir || '.'}, Node ${suggestion.nodeVersion}${from ? ` (${from})` : ''}`;
  const found = suggestion.framework
    ? `Detected ${FRAMEWORKS[suggestion.framework] ?? suggestion.framework} (package.json): ${settings}`
    : `No framework detected: ${settings}`;
  return [found, ...suggestion.notes.map((note) => `Note: ${DETECT_NOTES[note] ?? note}`)];
}

async function git(action: string | undefined, name: string | undefined, options: Options) {
  const { api } = await signedIn();
  const project = await target(api, options);
  if (!action || action === 'status') {
    const settings = await api.git(project.id);
    if (options.json) console.log(JSON.stringify(settings, null, 2));
    else showGit(settings);
    return;
  }
  if (action === 'disconnect') {
    await api.disconnectGit(project.id);
    console.log(`${green('✓')} ${bold(project.slug)} no longer builds from Git.`);
    return;
  }
  if (action !== 'connect')
    throw new UsageError(`Unknown action "${action}": connect or disconnect.`);
  if (!name || !/^[\w.-]+\/[\w.-]+$/.test(name)) {
    throw new UsageError('Which repository? codeqlick git connect <owner/repo>');
  }
  const team = project.team.slug;
  const github = await api.teamGithub(team);
  if (!github.configured) throw new UsageError("Builds from Git aren't available yet.");
  const consoleUrl = `${CONSOLE}/en/console/${team}/${project.slug}?tab=git`;
  const installations = github.installations.filter((i) => !i.suspended);
  if (installations.length === 0) {
    throw new UsageError(
      `Install Codeqlick's GitHub app first (it needs the browser): ${consoleUrl}`,
    );
  }
  const wanted = name.toLowerCase();
  for (const installation of installations) {
    const repo = (await api.repos(team, installation.id)).find(
      (r) => r.fullName.toLowerCase() === wanted,
    );
    if (!repo) continue;
    const branch = options.branch ?? repo.defaultBranch;
    const current = await api.git(project.id);
    let suggestion: DetectedSettings | null = null;
    const missing =
      options.build === undefined || options.output === undefined || options.node === undefined;
    if (missing && suggestionApplies(current, repo.id)) {
      try {
        suggestion = await api.detect(team, {
          installationId: installation.id,
          repoId: repo.id,
          branch,
          // The API keeps the saved root folder when --root isn't given, so detect in that one.
          rootDir: options.root ?? current.rootDir,
        });
        for (const line of detectSummary(suggestion)) console.log(line);
      } catch (error) {
        console.error(detectFailed(current, error as Error));
      }
    }
    const settings = await api.setGit(project.id, {
      installationId: installation.id,
      repoId: repo.id,
      branch,
      rootDir: options.root,
      installCommand: options.install,
      ...withSuggestion(options, suggestion),
    });
    console.log(`${green('✓')} ${bold(project.slug)} builds from ${bold(repo.fullName)}.`);
    showGit(settings);
    console.log(
      dim(`  Pushes to ${settings.branch} are published; push now, or: codeqlick builds start`),
    );
    return;
  }
  throw new UsageError(
    `The app can't see ${name}: add it to the app's repositories on GitHub (${consoleUrl}).`,
  );
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks)
    .toString('utf8')
    .replace(/\r?\n$/, '');
}

/** Asks for a value without showing what is typed. */
async function askSecret(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  process.stdout.write(question);
  (rl as unknown as { _writeToOutput: (text: string) => void })._writeToOutput = () => undefined;
  try {
    return await rl.question('');
  } finally {
    rl.close();
    process.stdout.write('\n');
  }
}

async function env(
  action: string | undefined,
  key: string | undefined,
  value: string | undefined,
  options: Options,
) {
  const { api } = await signedIn();
  const project = await target(api, options);
  const show = (items: Awaited<ReturnType<Api['env']>>) => {
    if (options.json) return console.log(JSON.stringify(items, null, 2));
    if (items.length === 0) console.log(dim('No variables yet: codeqlick env add <KEY>'));
    for (const v of items) {
      const where = [v.production && 'production', v.preview && 'preview'].filter(Boolean);
      const branch = v.branch ? `  branch ${v.branch}` : '';
      const when = dim(new Date(v.updatedAt).toLocaleString());
      console.log(`${bold(v.key)}  ${where.join(', ')}${branch}  ${when}`);
    }
  };
  if (!action || action === 'ls' || action === 'list') return show(await api.env(project.id));
  if (action === 'import') return importEnvFile(api, project.id, key, options);
  if (!key || !ENV_KEY.test(key)) {
    throw new UsageError(
      `Which variable? codeqlick env ${action} <KEY> (upper-case letters, digits, _)`,
    );
  }
  const branch = envBranch(options);
  if (action === 'rm' || action === 'remove') {
    await api.deleteEnv(project.id, key, branch);
    console.log(`${green('✓')} Deleted ${key}${branch ? ` (branch ${branch})` : ''}`);
    return;
  }
  if (action !== 'add' && action !== 'set')
    throw new UsageError(`Unknown action "${action}": add or rm.`);
  const targets = envTargets(options);
  const secret =
    value ??
    (process.stdin.isTTY ? await askSecret(`Value of ${key} (hidden): `) : await readStdin());
  if (secret.length > 4096) throw new UsageError('Values are at most 4 KB.');
  const items = await api.setEnv(project.id, { key, value: secret, ...targets });
  if (options.json) return show(items);
  const where = targets.branch ? ` for previews of ${targets.branch}` : '';
  console.log(`${green('✓')} Saved ${bold(key)}${where}: it applies from the next build.`);
}

/** `--branch` of `env add` / `env rm`, trimmed; undefined without it. */
export function envBranch(options: Pick<Options, 'branch'>): string | undefined {
  if (options.branch === undefined) return undefined;
  const branch = options.branch.trim();
  if (!branch || /\s/.test(branch)) {
    throw new UsageError('--branch needs a Git branch name, e.g. --branch staging');
  }
  return branch;
}

/**
 * Where `env add` saves a variable: both targets when neither flag is given; with `--branch`,
 * previews of that branch only (architecture 4.13).
 */
export function envTargets(options: Pick<Options, 'production' | 'preview' | 'branch'>): {
  production: boolean;
  preview: boolean;
  branch?: string;
} {
  const branch = envBranch(options);
  if (branch) {
    if (options.production) {
      throw new UsageError('A branch variable is for previews only: drop --production.');
    }
    return { production: false, preview: true, branch };
  }
  const both = !options.production && !options.preview;
  return {
    production: both || options.production === true,
    preview: both || options.preview === true,
  };
}

/** A refused import's problems, one line each (the API never sends values back). */
export function importErrorLines(errors: ApiFieldError[]): string[] {
  return errors.map((e) => {
    const where = e.line === undefined ? '' : `line ${e.line}: `;
    const name = e.key ? `${e.key}: ` : '';
    return `  ${where}${name}${e.message}`;
  });
}

/** The most a `.env` file imported at once may weigh. */
const ENV_IMPORT_MAX_BYTES = 256 * 1024;

async function importEnvFile(
  api: Api,
  projectId: string,
  file: string | undefined,
  options: Options,
) {
  if (!file) {
    throw new UsageError(
      'Which file? codeqlick env import <file> [--production] [--preview] [--overwrite]',
    );
  }
  if (file === '-' && process.stdin.isTTY) {
    throw new UsageError(
      '"-" reads the file from standard input: pipe it in (codeqlick env import - < .env).',
    );
  }
  let content: string;
  try {
    content = file === '-' ? await readStdin() : await readFile(file, 'utf8');
  } catch (error) {
    throw new UsageError(`Can't read ${file}: ${(error as Error).message}`);
  }
  if (Buffer.byteLength(content, 'utf8') > ENV_IMPORT_MAX_BYTES) {
    throw new UsageError('The file is over 256 KB.');
  }
  if (options.branch !== undefined) {
    throw new UsageError('env import saves variables for every build: --branch is for env add.');
  }
  const input = { content, ...envTargets(options), overwrite: options.overwrite === true };
  let result: EnvImportResult;
  try {
    result = await api.importEnv(projectId, input);
  } catch (error) {
    if (error instanceof ApiError && error.errors.some((e) => e.line !== undefined)) {
      const lines = importErrorLines(error.errors);
      throw new UsageError([`Nothing was imported from ${file}:`, ...lines].join('\n'));
    }
    throw error;
  }
  if (options.json) return console.log(JSON.stringify(result, null, 2));
  const list = (keys: string[]) => (keys.length > 0 ? keys.join(', ') : dim('none'));
  console.log(`${green('✓')} Imported ${file}: it applies from the next build.`);
  console.log(`  created  ${list(result.created)}`);
  console.log(`  updated  ${list(result.updated)}`);
  const hint = result.skipped.length > 0 ? dim(' (already there: --overwrite replaces them)') : '';
  console.log(`  skipped  ${list(result.skipped)}${hint}`);
}

const FINISHED: BuildStatus[] = ['SUCCEEDED', 'FAILED', 'CANCELED'];

function statusText(status: BuildStatus): string {
  const text = {
    QUEUED: 'queued',
    RUNNING: 'building',
    SUCCEEDED: 'ready',
    FAILED: 'failed',
    CANCELED: 'canceled',
  }[status];
  return status === 'SUCCEEDED' ? green(text) : status === 'FAILED' ? pink(text) : dim(text);
}

function duration(ms: number | null): string {
  if (ms === null) return '';
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/** What a build was for: the pull request, or the branch (with the hook's name for hook builds). */
export function buildSubject(b: Pick<Build, 'pullRequest' | 'branch' | 'trigger' | 'hookName'>) {
  if (b.pullRequest) return `#${b.pullRequest}`;
  return b.trigger === 'hook' ? `${b.branch} (hook ${b.hookName ?? '?'})` : b.branch;
}

function buildLine(b: Build): string {
  const subject = buildSubject(b);
  const message = (b.commitMessage ?? '').split('\n')[0]!.slice(0, 60);
  return [
    bold(`${b.number}`.padStart(4)),
    statusText(b.status).padEnd(tty ? 17 : 8),
    b.target.padEnd(10),
    subject,
    dim(b.commit.slice(0, 7)),
    duration(b.durationMs),
    message,
  ]
    .filter(Boolean)
    .join('  ');
}

/** Prints a build's log until it finishes; the exit code is 1 unless it succeeded. */
async function follow(api: Api, project: Project, number: number): Promise<number> {
  let after = 0;
  let waiting = false;
  for (;;) {
    const build = await api.build(project.id, number, after);
    if (build.log) process.stdout.write(build.log);
    after = build.logOffset;
    if (build.status === 'QUEUED' && !waiting) {
      console.log(dim(`Build ${number} is queued: waiting for a build server…`));
      waiting = true;
    }
    if (FINISHED.includes(build.status)) {
      if (build.log && !build.log.endsWith('\n')) process.stdout.write('\n');
      if (build.status === 'SUCCEEDED') {
        const deployment = (await allDeployments(api, project.id)).find(
          (d) => d.id === build.deploymentId,
        );
        console.log(
          `${green('✓')} Build ${number} is ready (${duration(build.durationMs)})${deployment ? `: ${deployment.url}` : ''}`,
        );
        if (build.target === 'production')
          console.log(`${green('✓')} Published: ${bold(project.url)}`);
        warnProtected(project.protection, {
          preview: deployment !== undefined,
          production: build.target === 'production',
        });
        return 0;
      }
      console.error(
        `Build ${number} ${build.status === 'FAILED' ? `failed${build.error ? `: ${build.error}` : ''}` : 'was canceled'}.`,
      );
      return 1;
    }
    await sleep(2_000);
  }
}

async function builds(action: string | undefined, arg: string | undefined, options: Options) {
  const { api } = await signedIn();
  const project = await target(api, options);
  if (!action || action === 'ls' || action === 'list') {
    const list = await api.builds(project.id);
    if (options.json) console.log(JSON.stringify(list, null, 2));
    else if (list.length === 0)
      console.log(dim('No builds yet: push to the repository, or codeqlick builds start'));
    else list.forEach((b) => console.log(buildLine(b)));
    return 0;
  }
  if (action === 'start') {
    const build = await api.startBuild(project.id, options.branch, options['no-cache']);
    if (options.json) {
      console.log(JSON.stringify(build, null, 2));
      return 0;
    }
    console.log(
      `Build ${bold(String(build.number))}: ${build.branch} ${dim(build.commit.slice(0, 7))} (${build.target})`,
    );
    return follow(api, project, build.number);
  }
  if (action === 'cancel') {
    const number = Number(arg);
    if (!Number.isInteger(number) || number < 1)
      throw new UsageError('Which build? codeqlick builds cancel <number>');
    const build = await api.cancelBuild(project.id, number);
    console.log(`${green('✓')} Build ${build.number} is ${statusText(build.status)}.`);
    return 0;
  }
  throw new UsageError(`Unknown action "${action}": start or cancel.`);
}

/** The hook an argument names: its id, else its name (names are unique in a project). */
export function findHook<T extends { id: string; name: string }>(
  hooks: T[],
  ref: string,
): T | undefined {
  return hooks.find((h) => h.id === ref) ?? hooks.find((h) => h.name === ref);
}

function showHook(h: DeployHook): void {
  const called = h.lastCalledAt ? new Date(h.lastCalledAt).toLocaleString() : 'never called';
  console.log(
    `${bold(h.name)}  ${h.branch}  ${dim(`${h.prefix}…`)}  ${dim(h.createdBy?.name ?? '')}  ${dim(called)}`,
  );
}

async function hooks(action: string | undefined, arg: string | undefined, options: Options) {
  const { api } = await signedIn();
  const project = await target(api, options);
  if (!action || action === 'ls' || action === 'list') {
    const list = await api.hooks(project.id);
    if (options.json) console.log(JSON.stringify(list, null, 2));
    else if (list.length === 0) console.log(dim('No deploy hooks yet: codeqlick hooks add <name>'));
    else list.forEach(showHook);
    return;
  }
  if (action === 'add') {
    if (!arg || arg.length > 60)
      throw new UsageError('What name (1-60)? codeqlick hooks add <name>');
    const hook = await api.createHook(project.id, arg, options.branch);
    if (options.json) return console.log(JSON.stringify(hook, null, 2));
    console.log(`${green('✓')} Deploy hook ${bold(hook.name)} builds ${bold(hook.branch)}.`);
    console.log(`\n  ${hook.url ?? ''}\n`);
    console.log(
      "Paste it in your CMS's webhook (a POST, no body needed). It is shown only now: keep it secret.",
    );
    return;
  }
  if (action === 'rm' || action === 'remove') {
    if (!arg) throw new UsageError('Which hook? codeqlick hooks rm <id or name>');
    const found = findHook(await api.hooks(project.id), arg);
    if (!found) throw new UsageError(`${project.slug} has no deploy hook "${arg}".`);
    await api.deleteHook(project.id, found.id);
    console.log(`${green('✓')} Deleted ${found.name}: its URL no longer works.`);
    return;
  }
  throw new UsageError(`Unknown action "${action}": add or rm.`);
}

async function logs(arg: string | undefined, options: Options): Promise<number> {
  const { api } = await signedIn();
  const project = await target(api, options);
  let number = arg === undefined ? NaN : Number(arg);
  if (arg === undefined) {
    const latest = (await api.builds(project.id, 1))[0];
    if (!latest) throw new UsageError('No builds yet.');
    number = latest.number;
  }
  if (!Number.isInteger(number) || number < 1)
    throw new UsageError('Which build? codeqlick logs <number>');
  if (options.out === undefined) return follow(api, project, number);
  if (!options.out) throw new UsageError('--out needs a file name.');
  const file = logPath(options.out);
  if (!options.force && (await exists(file))) {
    throw new UsageError(`${file} already exists: pass --force to overwrite it.`);
  }
  const body = await api.buildLog(project.id, number);
  let size: number;
  try {
    size = await saveArchive(body, file);
  } catch (error) {
    throw downloadFailure(error, file);
  }
  const shown = relative(process.cwd(), file) || file;
  console.log(`${green('✓')} Build ${bold(String(number))} log saved to ${shown} (${bytes(size)})`);
  return 0;
}

// ── Entry ─────────────────────────────────────────────────────────────────────────────────────

const PERIODS: AnalyticsPeriod[] = ['24h', '7d', '30d', '90d', '365d'];

function table(title: string, rows: AnalyticsRow[], unit: string): void {
  console.log(`\n${bold(title)}`);
  if (rows.length === 0) return console.log(dim('  nothing yet'));
  const width = Math.min(48, Math.max(...rows.map((r) => r.key.length)));
  for (const row of rows) {
    console.log(
      `  ${row.key.slice(0, 48).padEnd(width)}  ${String(row.visitors).padStart(6)} visitors  ${String(row.count).padStart(6)} ${unit}`,
    );
  }
}

/**
 * The change of a total against the previous period: `+12 %`, `-8 %`, `0 %`, `new` (nothing
 * before, something now) or null (both 0, or the previous window isn't complete).
 */
export function changeText(current: number, previous: number, complete: boolean): string | null {
  if (!complete) return null;
  if (previous === 0) return current > 0 ? 'new' : null;
  const percent = Math.round(((current - previous) / previous) * 100);
  return percent > 0 ? `+${percent} %` : `${percent === 0 ? 0 : percent} %`;
}

/** A total with its change next to it, e.g. `120 visitors (+12 %)`. */
export function totalText(
  current: number,
  previous: number,
  complete: boolean,
  label: string,
): string {
  const change = changeText(current, previous, complete);
  return `${bold(String(current))} ${label}${change ? ` ${dim(`(${change})`)}` : ''}`;
}

async function analytics(options: Options): Promise<void> {
  const period = (options.period ?? '7d') as AnalyticsPeriod;
  if (!PERIODS.includes(period)) throw new UsageError(`--period is one of ${PERIODS.join(', ')}.`);
  const { api } = await signedIn();
  const project = await target(api, options);
  const report = await api.analytics(project.id, period);
  if (options.json) return console.log(JSON.stringify(report, null, 2));
  if (!report.enabled) {
    console.log(
      dim(`Analytics are off for ${project.slug}: switch them on in the console and add`),
    );
    console.log(dim(`  ${report.snippet}`));
  }
  const { totals, previous } = report;
  console.log(
    `${bold(project.slug)} · ${period}: ${totalText(totals.visitors, previous.visitors, previous.complete, 'visitors')}, ${totalText(totals.pageviews, previous.pageviews, previous.complete, 'page views')}`,
  );
  table('Pages', report.pages, 'views');
  table('Sources', report.referrers, 'views');
  if (report.events.length > 0) table('Events', report.events, 'times');
}

/** The state a monitor shows: `PAUSED` also when it is switched off. */
export function monitorState(m: Pick<Monitor, 'enabled' | 'status'>): Monitor['status'] {
  return m.enabled ? m.status : 'PAUSED';
}

/** A span of time as `5 min`, `3 h` or `2 d`. */
export function spanText(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 1) return '<1 min';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours} h` : `${Math.floor(hours / 24)} d`;
}

/** The rows of the `monitors` table, plain text (colours are added when printing). */
export function monitorRows(
  monitors: Monitor[],
  now: number = Date.now(),
): Array<{ name: string; kind: string; state: Monitor['status']; since: string; last: string }> {
  return monitors.map((m) => {
    const checked = m.kind === 'HTTP' ? m.lastCheckedAt : m.lastPingAt;
    return {
      name: m.name,
      kind: m.kind,
      state: monitorState(m),
      since: spanText(now - Date.parse(m.statusSince)),
      last: checked ? `${spanText(now - Date.parse(checked))} ago` : '-',
    };
  });
}

/** The table `codeqlick monitors` prints: a header, then a line per monitor. */
export function monitorTable(monitors: Monitor[], now: number = Date.now()): string[] {
  const rows = monitorRows(monitors, now);
  const head = { name: 'NAME', kind: 'KIND', state: 'STATE', since: 'SINCE', last: 'LAST CHECK' };
  const all = [head, ...rows];
  const w = (key: 'name' | 'kind' | 'state' | 'since') =>
    Math.max(...all.map((r) => r[key].length));
  const widths = { name: w('name'), kind: w('kind'), state: w('state'), since: w('since') };
  const stateColour = (state: string) => (state === 'UP' ? green : state === 'DOWN' ? pink : dim);
  return all.map((r, i) => {
    const cells = [
      r.name.padEnd(widths.name),
      r.kind.padEnd(widths.kind),
      r.state.padEnd(widths.state),
      r.since.padEnd(widths.since),
      r.last,
    ];
    if (i === 0) return dim(cells.join('  '));
    return [cells[0], cells[1], stateColour(r.state)(cells[2]!), cells[3], cells[4]].join('  ');
  });
}

/** Finds the monitor an argument names: its id first, then its exact name. */
export function findMonitors<T extends { id: string; name: string }>(
  monitors: T[],
  ref: string,
): T[] {
  const byId = monitors.find((m) => m.id === ref);
  return byId ? [byId] : monitors.filter((m) => m.name === ref);
}

/** The one monitor an argument names; no match or several is an error that says so. */
export function pickMonitor<T extends { id: string; name: string; kind: string }>(
  monitors: T[],
  ref: string,
  team: string,
): T {
  const matches = findMonitors(monitors, ref);
  if (matches.length === 0)
    throw new UsageError(`There is no monitor "${ref}" in the team "${team}".`);
  if (matches.length > 1) {
    throw new UsageError(
      [
        `${matches.length} monitors are named "${ref}": use an id.`,
        ...matches.map((m) => `  ${m.id}  ${m.kind}`),
      ].join('\n'),
    );
  }
  return matches[0]!;
}

/** Pauses or resumes; a monitor already in the wanted state is returned without a request. */
export async function changeEnabled(
  api: Pick<Api, 'setMonitorEnabled'>,
  monitor: Monitor,
  enabled: boolean,
): Promise<Monitor> {
  return monitor.enabled === enabled ? monitor : api.setMonitorEnabled(monitor.id, enabled);
}

async function monitors(
  action: string | undefined,
  ref: string | undefined,
  options: Options,
): Promise<void> {
  const list = !action || action === 'ls' || action === 'list';
  if (!list && action !== 'pause' && action !== 'resume')
    throw new UsageError(`Unknown action "${action}": pause or resume.`);
  if (!list && !ref) throw new UsageError(`Which monitor? codeqlick monitors ${action} <id|name>`);
  const { api } = await signedIn();
  const team = await teamOf(api, options);
  const { items } = await api.monitors(team);
  if (list) {
    if (options.json) return console.log(JSON.stringify({ items }, null, 2));
    if (items.length === 0) return console.log(dim('No monitors yet'));
    for (const line of monitorTable(items)) console.log(line);
    return;
  }
  const monitor = pickMonitor(items, ref!, team);
  const enable = action === 'resume';
  const updated = await changeEnabled(api, monitor, enable);
  if (options.json) return console.log(JSON.stringify(updated, null, 2));
  console.log(`${green('✓')} ${enable ? 'Resumed' : 'Paused'} ${bold(monitor.name)}`);
}

/** A value typed on the command line: JSON when it parses, otherwise the text itself. */
export function parseValue(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

const KV_KEY = /^[A-Za-z0-9._:-]{1,256}$/;

async function kv(
  action: string | undefined,
  key: string | undefined,
  value: string | undefined,
  options: Options,
): Promise<number> {
  const { api } = await signedIn();
  const project = await target(api, options);
  if (!action || action === 'ls' || action === 'list') {
    const prefix = action ? key : undefined;
    let cursor: string | undefined;
    const items = [];
    let usage: Awaited<ReturnType<Api['kvList']>>['usage'] | undefined;
    do {
      const page = await api.kvList(project.id, prefix, cursor);
      items.push(...page.items);
      usage = page.usage;
      cursor = page.cursor ?? undefined;
    } while (cursor && items.length < 1000);
    if (options.json) return (console.log(JSON.stringify({ items, usage }, null, 2)), 0);
    if (items.length === 0) console.log(dim('No keys yet: codeqlick kv set <key> <value>'));
    for (const item of items) {
      const expires = item.expiresAt
        ? dim(` expires ${new Date(item.expiresAt).toLocaleString()}`)
        : '';
      console.log(`${bold(item.key)}  ${dim(`${item.size} B`)}${expires}`);
    }
    if (usage) console.log(dim(`${usage.keys} of ${usage.maxKeys} keys`));
    return 0;
  }
  if (!key || !KV_KEY.test(key)) {
    throw new UsageError(
      `Which key? codeqlick kv ${action} <key> (letters, digits, ".", "_", "-", ":")`,
    );
  }
  switch (action) {
    case 'get': {
      const entry = await api.kvGet(project.id, key);
      console.log(
        options.json
          ? JSON.stringify(entry, null, 2)
          : typeof entry.value === 'string'
            ? entry.value
            : JSON.stringify(entry.value, null, 2),
      );
      return 0;
    }
    case 'set': {
      if (value === undefined) throw new UsageError('What value? codeqlick kv set <key> <value>');
      const raw = value === '-' ? await readStdin() : value;
      const ttl = options.ttl === undefined ? undefined : Number(options.ttl);
      if (ttl !== undefined && (!Number.isInteger(ttl) || ttl < 1)) {
        throw new UsageError('--ttl is a whole number of seconds.');
      }
      const entry = await api.kvSet(project.id, key, parseValue(raw), ttl);
      if (options.json) console.log(JSON.stringify(entry, null, 2));
      else console.log(`${green('✓')} Saved ${bold(key)} (${entry.size} B)`);
      return 0;
    }
    case 'rm':
    case 'remove':
      await api.kvDelete(project.id, key);
      console.log(`${green('✓')} Deleted ${key}`);
      return 0;
    case 'incr': {
      const by = options.by === undefined ? 1 : Number(options.by);
      if (!Number.isInteger(by)) throw new UsageError('--by is a whole number.');
      const result = await api.kvIncr(project.id, key, by);
      console.log(options.json ? JSON.stringify(result, null, 2) : String(result.value));
      return 0;
    }
    default:
      throw new UsageError(`Unknown action "${action}": ls, get, set, rm or incr.`);
  }
}

// ── Password protection ───────────────────────────────────────────────────────────────────────

const PROTECT_MODES: Record<string, ProtectionMode> = {
  off: 'OFF',
  previews: 'PREVIEWS',
  all: 'ALL',
};

/** `protect <action>`'s mode: off, previews or all (any case); null when it's none of them. */
export function parseProtectMode(action: string): ProtectionMode | null {
  const key = action.toLowerCase();
  return Object.hasOwn(PROTECT_MODES, key) ? (PROTECT_MODES[key] ?? null) : null;
}

/** `--days`: 1, 7 or 30; undefined keeps the current days; null when it's anything else. */
export function parseProtectDays(text: string | undefined): ProtectionDays | undefined | null {
  if (text === undefined) return undefined;
  const days = Number(text.trim());
  return days === 1 || days === 7 || days === 30 ? days : null;
}

/**
 * The note for printed addresses that ask visitors for the password, or null when none does:
 * a deployment's address is protected with PREVIEWS and ALL, production only with ALL.
 */
export function protectionNote(
  mode: ProtectionMode,
  printed: { preview: boolean; production: boolean },
): string | null {
  const preview = printed.preview && mode !== 'OFF';
  const production = printed.production && mode === 'ALL';
  if (!preview && !production) return null;
  const what =
    printed.preview && printed.production
      ? production
        ? 'Both addresses ask'
        : "The deployment's address asks (the published one doesn't)"
      : 'The address asks';
  return `${what} visitors for the password (codeqlick protect).`;
}

/** Prints the note on standard error, so `--url-only` stays one line on standard output. */
function warnProtected(
  mode: ProtectionMode | undefined,
  printed: { preview: boolean; production: boolean },
): void {
  const note = protectionNote(mode ?? 'OFF', printed);
  if (note) console.error(note);
}

/** One line about the bypass token: its prefix and last use, or that none is set. */
export function bypassSummary(bypass: ProtectionBypass | null): string {
  if (!bypass) return 'none (create one with: codeqlick protect bypass)';
  const used = bypass.lastUsedAt
    ? `last used ${new Date(bypass.lastUsedAt).toLocaleString()}`
    : 'never used';
  return `${bypass.prefix}… (${used})`;
}

function showProtection(project: Project, protection: Protection): void {
  if (protection.mode === 'OFF') {
    console.log(`${bold(project.slug)}  ${dim('no password: every address is public')}`);
    console.log(dim('  Turn it on with: codeqlick protect previews|all'));
    if (protection.bypass)
      console.log(`  ${dim('bypass'.padEnd(9))}${bypassSummary(protection.bypass)}`);
    return;
  }
  const where =
    protection.mode === 'ALL'
      ? "every address (the deployments', production and your domains)"
      : "the deployments' addresses (production stays public)";
  console.log(`${bold(project.slug)}  ${pink('password')} on ${where}`);
  const rows: Array<[string, string]> = [
    ['access', `${protection.days} ${protection.days === 1 ? 'day' : 'days'} once entered`],
    ['password', protection.hasPassword ? 'set' : 'none'],
    ['bypass', bypassSummary(protection.bypass)],
  ];
  if (protection.updatedAt) rows.push(['changed', new Date(protection.updatedAt).toLocaleString()]);
  for (const [name, value] of rows) console.log(`  ${dim(name.padEnd(9))}${value}`);
}

/** The new password: asked twice without echo in a terminal, else standard input; '' keeps it. */
async function newPassword(hasPassword: boolean): Promise<string | undefined> {
  const keep = hasPassword ? ', empty keeps the current one' : '';
  let password: string;
  if (process.stdin.isTTY) {
    password = await askSecret(`Password (8-128 characters${keep}, hidden): `);
    if (password && (await askSecret('Again: ')) !== password) {
      throw new UsageError("The passwords don't match.");
    }
  } else password = await readStdin();
  if (!password) {
    if (!hasPassword) throw new UsageError('Turning protection on needs a password.');
    return undefined;
  }
  if (password.length < 8 || password.length > 128) {
    throw new UsageError('The password has 8 to 128 characters.');
  }
  return password;
}

/**
 * `protect bypass`: makes or replaces the bypass token. Only the token goes to standard output
 * (so it pipes into a CI secret); everything else goes to standard error. `--revoke` removes it.
 */
async function protectBypass(options: Options): Promise<void> {
  const { api } = await signedIn();
  const project = await target(api, options);
  if (options.revoke) {
    await api.revokeBypass(project.id);
    if (options.json) return console.log(JSON.stringify({}, null, 2));
    console.error(`${green('✓')} The bypass token of ${bold(project.slug)} is revoked.`);
    return;
  }
  const created = await api.createBypass(project.id);
  if (options.json) {
    return console.log(
      JSON.stringify(
        { token: created.token, prefix: created.prefix, createdAt: created.createdAt },
        null,
        2,
      ),
    );
  }
  console.log(created.token);
  console.error(
    [
      `${green('✓')} New bypass token for ${bold(project.slug)} (${created.prefix}…). It is shown only now; any previous token stopped working.`,
      dim('  Send it as a header to reach protected addresses without the password:'),
      dim('    X-Codeqlick-Bypass: <token>'),
      dim('  Store it as a secret: codeqlick protect bypass | gh secret set CQ_BYPASS'),
    ].join('\n'),
  );
}

async function protect(action: string | undefined, options: Options): Promise<void> {
  if (action?.toLowerCase() === 'bypass') return protectBypass(options);
  if (options.revoke) throw new UsageError('--revoke goes with "protect bypass".');
  const mode = action === undefined ? undefined : parseProtectMode(action);
  if (mode === null) throw new UsageError(`Unknown action "${action}": previews, all or off.`);
  const days = parseProtectDays(options.days);
  if (days === null) throw new UsageError('--days is 1, 7 or 30.');
  const { api } = await signedIn();
  const project = await target(api, options);
  const current = await api.protection(project.id);
  if (mode === undefined) {
    if (options.json) console.log(JSON.stringify(current, null, 2));
    else showProtection(project, current);
    return;
  }
  const password = mode === 'OFF' ? undefined : await newPassword(current.hasPassword);
  const saved = await api.setProtection(project.id, {
    mode,
    ...(password === undefined ? {} : { password }),
    ...(days === undefined ? {} : { days }),
  });
  if (options.json) return console.log(JSON.stringify(saved, null, 2));
  console.log(
    `${green('✓')} ${mode === 'OFF' ? 'Password protection is off' : 'Saved'}${password ? ' (a new password: visitors enter it again)' : ''}.`,
  );
  showProtection(project, saved);
}

// ── Databases and storage ─────────────────────────────────────────────────────────────────────

const json = (value: unknown) => console.log(JSON.stringify(value, null, 2));

/** The project's databases; an error when databases aren't set up on this server. */
async function configuredDatabases(api: Api, project: Project): Promise<CloudDatabase[]> {
  const list = await api.databases(project.id);
  if (!list.configured) throw new CommandError("Databases aren't set up on this server.");
  return list.items;
}

/** Runs a command with the terminal's input and output; its exit code. */
function runInherited(command: string, args: string[], env: NodeJS.ProcessEnv): Promise<number> {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { stdio: 'inherit', env });
    child.on('error', fail);
    child.on('exit', (code, signal) => done(code ?? (signal ? 1 : 0)));
  });
}

const RESET_QUESTION = (name: string) =>
  `Reset the password of ${name}? Apps using the old one stop connecting.`;

async function db(
  action: string | undefined,
  name: string | undefined,
  options: Options,
): Promise<number> {
  const list = !action || action === 'ls' || action === 'list';
  if (!list && !['create', 'url', 'rm', 'remove', 'psql'].includes(action))
    throw new UsageError(`Unknown action "${action}": ls, create, url, rm or psql.`);
  if (!list && !name) throw new UsageError(`Which database? codeqlick db ${action} <name>`);
  if (options.reset && action !== 'psql') throw new UsageError('--reset goes with "db psql".');
  const { api } = await signedIn();
  const project = await target(api, options);
  if (list) {
    const answer = await api.databases(project.id);
    if (options.json) return (json(answer), 0);
    if (!answer.configured) return (console.log(dim("Databases aren't set up on this server.")), 0);
    if (answer.items.length === 0) {
      console.log(dim('No databases yet: codeqlick db create <name>'));
      return 0;
    }
    for (const line of databaseTable(answer.items)) console.log(line);
    return 0;
  }
  if (action === 'create') {
    const created = await api.createDatabase(project.id, name!);
    if (options.json) return (json(created), 0);
    console.log(`${green('✓')} Database ${bold(created.name)} created.`);
    console.log(`\n  ${created.connectionUrl}\n`);
    console.log(
      "This URL holds the password: it won't be shown again. Keep it secret (`codeqlick db url` resets it).",
    );
    return 0;
  }
  const found = pickByRef(await configuredDatabases(api, project), name!, 'database', project.slug);
  if (action === 'url') {
    await confirm(RESET_QUESTION(found.name), options.yes);
    const reset = await api.resetDatabasePassword(project.id, found.id);
    if (options.json) return (json(reset), 0);
    console.log(reset.connectionUrl);
    console.error(dim("  A new password: it won't be shown again."));
    return 0;
  }
  if (action === 'rm' || action === 'remove') {
    await confirm(`Delete the database ${found.name} and all its data?`, options.yes);
    await api.deleteDatabase(project.id, found.id);
    if (options.json) return (json({}), 0);
    console.log(`${green('✓')} Deleted the database ${found.name}.`);
    return 0;
  }
  // psql: the URL without the password (psql asks for it), or the new one through PGPASSWORD.
  const psql = await findExecutable('psql');
  if (!psql) throw new CommandError("psql isn't installed (or isn't in PATH).");
  let password: string | undefined;
  let url = found.connectionUrl;
  if (options.reset) {
    await confirm(RESET_QUESTION(found.name), options.yes);
    const reset = await api.resetDatabasePassword(project.id, found.id);
    password = reset.password;
    url = reset.connectionUrl;
  }
  const call = psqlInvocation(psql, url, password);
  return runInherited(call.command, call.args, call.env);
}

/** The project's buckets; an error when storage isn't set up on this server. */
async function configuredBuckets(api: Api, project: Project): Promise<CloudBuckets> {
  const list = await api.buckets(project.id);
  if (!list.configured) throw new CommandError("Storage isn't set up on this server.");
  return list;
}

const BUCKET_ACTIONS = ['create', 'rm', 'remove', 'keys', 'key', 'public', 'cors'];

async function buckets(args: string[], options: Options): Promise<number> {
  const [action, name, ...more] = args;
  const list = !action || action === 'ls' || action === 'list';
  if (!list && !BUCKET_ACTIONS.includes(action)) {
    throw new UsageError(`Unknown action "${action}": ls, create, rm, keys, key, public or cors.`);
  }
  // `key create|rm <bucket> …`: the bucket comes after the key's action.
  const keyAction = action === 'key' ? name : undefined;
  if (action === 'key' && keyAction !== 'create' && keyAction !== 'rm' && keyAction !== 'remove')
    throw new UsageError('codeqlick buckets key create <bucket> | key rm <bucket> <key>');
  const bucketRef = action === 'key' ? more.shift() : name;
  if (!list && !bucketRef) {
    throw new UsageError(
      `Which bucket? codeqlick buckets ${action}${keyAction ? ` ${keyAction}` : ''} <bucket>`,
    );
  }
  const { api } = await signedIn();
  const project = await target(api, options);
  if (list) {
    const answer = await api.buckets(project.id);
    if (options.json) return (json(answer), 0);
    if (!answer.configured) return (console.log(dim("Storage isn't set up on this server.")), 0);
    console.log(
      dim(
        `Endpoint ${answer.endpoint} · region ${answer.region} · ${answer.publicCount} of ${answer.publicLimit} public`,
      ),
    );
    if (answer.items.length === 0) {
      console.log(dim('No buckets yet: codeqlick buckets create <name>'));
      return 0;
    }
    for (const line of bucketTable(answer.items)) console.log(line);
    return 0;
  }
  if (action === 'create') {
    const created = await api.createBucket(project.id, bucketRef!);
    if (options.json) return (json(created), 0);
    console.log(`${green('✓')} Bucket ${bold(created.name)} created.`);
    console.log(dim(`  Make a key for it: codeqlick buckets key create ${created.name}`));
    return 0;
  }
  const bucket = pickByRef(
    (await configuredBuckets(api, project)).items,
    bucketRef!,
    'bucket',
    project.slug,
  );
  switch (action) {
    case 'rm':
    case 'remove':
      await confirm(`Delete the bucket ${bucket.name} and its keys?`, options.yes);
      await api.deleteBucket(project.id, bucket.id);
      if (options.json) return (json({}), 0);
      console.log(`${green('✓')} Deleted the bucket ${bucket.name}.`);
      return 0;
    case 'keys':
      if (options.json) return (json(bucket.keys), 0);
      if (bucket.keys.length === 0)
        console.log(dim(`No keys yet: codeqlick buckets key create ${bucket.name}`));
      else for (const line of keyTable(bucket.keys)) console.log(line);
      return 0;
    case 'key':
      return keyAction === 'create'
        ? createKey(api, project, bucket, options)
        : removeKey(api, project, bucket, more[0], options);
    case 'public':
      return setPublic(api, project, bucket, more[0], options);
    default:
      return cors(api, project, bucket, more, options);
  }
}

async function createKey(
  api: Api,
  project: Project,
  bucket: CloudBucket,
  options: Options,
): Promise<number> {
  const created = await api.createBucketKey(
    project.id,
    bucket.id,
    options.name ?? 'cli',
    options.write === true,
  );
  if (options.json) return (json(created), 0);
  console.log(
    `${green('✓')} ${created.write ? 'Read-write' : 'Read-only'} key ${bold(created.name)} for ${bucket.name}:`,
  );
  const lines = columns([
    ['  endpoint', bucket.endpoint],
    ['  region', bucket.region],
    ['  bucket', bucket.name],
    ['  access key id', created.accessKeyId],
    ['  secret access key', created.secretAccessKey],
  ]);
  for (const line of lines) console.log(line);
  console.log(
    "The secret won't be shown again: keep it secret. S3 clients need path-style addresses (forcePathStyle).",
  );
  return 0;
}

async function removeKey(
  api: Api,
  project: Project,
  bucket: CloudBucket,
  ref: string | undefined,
  options: Options,
): Promise<number> {
  if (!ref) throw new UsageError('Which key? codeqlick buckets key rm <bucket> <key>');
  const key = pickKey(bucket.keys, ref, bucket.name);
  await confirm(
    `Delete the key ${key.name} (${key.accessKeyId}) of ${bucket.name}? Apps using it lose access.`,
    options.yes,
  );
  await api.deleteBucketKey(project.id, bucket.id, key.id);
  if (options.json) return (json({}), 0);
  console.log(`${green('✓')} Deleted the key ${key.name} (${key.accessKeyId}).`);
  return 0;
}

async function setPublic(
  api: Api,
  project: Project,
  bucket: CloudBucket,
  state: string | undefined,
  options: Options,
): Promise<number> {
  const value = state?.toLowerCase();
  if (value !== 'on' && value !== 'off')
    throw new UsageError(`On or off? codeqlick buckets public ${bucket.name} on|off`);
  if (value === 'on') {
    await confirm(
      `Anyone with the address will be able to read every file in ${bucket.name}.`,
      options.yes,
    );
  }
  const changed = await api.updateBucket(project.id, bucket.id, { public: value === 'on' });
  if (options.json) return (json(changed), 0);
  if (changed.public) {
    console.log(`${green('✓')} ${bold(changed.name)} is public. Its files are at:`);
    console.log(changed.publicUrl ?? '');
  } else console.log(`${green('✓')} ${bold(changed.name)} is private.`);
  return 0;
}

async function cors(
  api: Api,
  project: Project,
  bucket: CloudBucket,
  args: string[],
  options: Options,
): Promise<number> {
  const [sub, ...origins] = args;
  if (sub === undefined) {
    if (options.json) return (json(bucket.cors), 0);
    for (const line of corsLines(bucket.cors)) console.log(line);
    return 0;
  }
  if (sub !== 'set' && sub !== 'clear')
    throw new UsageError(`Unknown action "${sub}": codeqlick buckets cors <bucket> set|clear`);
  const rule =
    sub === 'clear'
      ? null
      : parseCors(origins, {
          methods: options.methods,
          headers: options.headers,
          'max-age': options['max-age'],
        });
  const changed = await api.updateBucket(project.id, bucket.id, { cors: rule });
  if (options.json) return (json(changed), 0);
  console.log(
    `${green('✓')} ${rule ? 'Saved the CORS rule of' : 'Cleared the CORS rule of'} ${bold(changed.name)}.`,
  );
  if (rule) for (const line of corsLines(changed.cors)) console.log(line);
  return 0;
}

export async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      team: { type: 'string' },
      project: { type: 'string' },
      prod: { type: 'boolean' },
      message: { type: 'string', short: 'm' },
      token: { type: 'string' },
      'url-only': { type: 'boolean' },
      'min-score': { type: 'string' },
      'fail-on': { type: 'string' },
      json: { type: 'boolean' },
      revoke: { type: 'boolean' },
      branch: { type: 'string' },
      'no-cache': { type: 'boolean' },
      root: { type: 'string' },
      install: { type: 'string' },
      build: { type: 'string' },
      output: { type: 'string' },
      node: { type: 'string' },
      production: { type: 'boolean' },
      preview: { type: 'boolean' },
      overwrite: { type: 'boolean' },
      period: { type: 'string' },
      ttl: { type: 'string' },
      by: { type: 'string' },
      days: { type: 'string' },
      out: { type: 'string', short: 'o' },
      force: { type: 'boolean' },
      yes: { type: 'boolean', short: 'y' },
      reset: { type: 'boolean' },
      name: { type: 'string' },
      write: { type: 'boolean' },
      methods: { type: 'string' },
      headers: { type: 'string' },
      'max-age': { type: 'string' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  });
  if (values.version) {
    console.log(VERSION);
    return 0;
  }
  const [command, ...rest] = positionals;
  if (values.help || !command) {
    console.log(HELP);
    return values.help ? 0 : 1;
  }
  const options: Options = values;
  try {
    switch (command) {
      case 'login':
        await login(options);
        break;
      case 'logout':
        await logout();
        break;
      case 'whoami':
        await whoami();
        break;
      case 'init':
        await init();
        break;
      case 'deploy':
        await deploy(rest[0], options);
        break;
      case 'deployments':
      case 'ls':
        await deployments(options);
        break;
      case 'promote':
        await promote(rest[0], options);
        break;
      case 'rollback':
        await rollback(options);
        break;
      case 'download':
        await download(rest[0], options);
        break;
      case 'unlock':
        await unlock(options);
        break;
      case 'files':
        await files(rest[0], options);
        break;
      case 'diff':
        await diff(rest[0], rest[1], options);
        break;
      case 'domains':
        await domains(rest[0], rest[1], options);
        break;
      case 'config':
        return await configCommand(rest[0], options);
      case 'open':
        await openSite(options);
        break;
      case 'audit':
        return await audit(rest[0], options);
      case 'git':
        await git(rest[0], rest[1], options);
        break;
      case 'env':
        await env(rest[0], rest[1], rest[2], options);
        break;
      case 'hooks':
        await hooks(rest[0], rest[1], options);
        break;
      case 'builds':
        return await builds(rest[0], rest[1], options);
      case 'logs':
        return await logs(rest[0], options);
      case 'analytics':
        await analytics(options);
        break;
      case 'kv':
        return await kv(rest[0], rest[1], rest[2], options);
      case 'monitors':
        await monitors(rest[0], rest[1], options);
        break;
      case 'protect':
        await protect(rest[0], options);
        break;
      case 'db':
        return await db(rest[0], rest[1], options);
      case 'buckets':
        return await buckets(rest, options);
      case 'client':
        await client(rest, options);
        break;
      default:
        throw new UsageError(`Unknown command "${command}". Run codeqlick --help.`);
    }
    return 0;
  } catch (error) {
    if (
      error instanceof UsageError ||
      error instanceof CommandError ||
      error instanceof ProjectFileError
    )
      console.error(error.message);
    else if (error instanceof ApiError) {
      console.error(
        error.status === 401
          ? 'Not signed in, or the token is invalid: run `codeqlick login`.'
          : formatApiError(error),
      );
    } else console.error((error as Error).message);
    return 1;
  }
}

// Run when executed, also through npm's bin link (not when imported by the tests).
const invoked = process.argv[1] ? realpathSync(process.argv[1]) : '';
if (invoked === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
