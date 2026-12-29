import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Api, ApiError, type ClientBrief, type ClientDraft, type ClientTask } from './api.ts';
import { DEFAULT_API } from './config.ts';
import { CommandError } from './storage.ts';

/**
 * `codeqlick client`: the brief, draft updates and tasks of a studio client's project, from its
 * repository or CI (architecture, "Command line for client projects"). It signs in with the
 * project's release key only: the saved session and CODEQLICK_TOKEN are never read here.
 */

const execute = promisify(execFile);

type Env = Record<string, string | undefined>;

const ACTIONS = 'brief, draft or tasks';
const TASK_ACTIONS = 'list, all, show, start, done or add';

/** The questions in the portal's order, with the English wording of each one. */
const QUESTIONS: ReadonlyArray<readonly [key: string, label: string]> = [
  ['business', 'What the business does'],
  ['goals', 'Goals'],
  ['success', 'How success is measured'],
  ['audience', 'Audience'],
  ['mustHave', 'Must-have features'],
  ['niceToHave', 'Nice to have'],
  ['references', 'References'],
  ['brandStatus', 'Brand (none / partial / complete)'],
  ['brandColors', 'Colours'],
  ['brandTone', 'Tone'],
  ['brandAssetsUrl', 'Logo and brand material'],
  ['content', 'Who prepares the content (client / codeqlick / both)'],
  ['domain', 'Domain'],
  ['services', 'Services and accounts'],
  ['deadline', 'Target date'],
  ['deadlineReason', 'Why that date'],
  ['other', 'Anything else'],
];

/** The API with the release key, or an error that says what is missing (never the key itself). */
function releaseApi(env: Env): Api {
  const key = env.CODEQLICK_RELEASE_KEY?.trim();
  if (!key)
    throw new CommandError('Set CODEQLICK_RELEASE_KEY to the release key of the project first.');
  // A key that can't go in a header would come back inside fetch's own error message.
  if (!/^[\x21-\x7e]+$/.test(key))
    throw new CommandError("CODEQLICK_RELEASE_KEY isn't a release key: copy it again.");
  const base = env.CODEQLICK_API || env.CODEQLICK_API_URL || DEFAULT_API;
  return new Api(base.replace(/\/+$/, ''), key);
}

/** The arguments of a command, refusing the ones it doesn't take (an unquoted title, usually). */
function takes(args: string[], required: number, optional: number, usage: string): string[] {
  const missing = args.slice(0, required).filter(Boolean).length < required;
  if (missing || args.length > required + optional) throw new CommandError(`Usage: ${usage}`);
  return args;
}

const print = (data: unknown) => console.log(JSON.stringify(data, null, 2));

// ── Brief ─────────────────────────────────────────────────────────────────────────────────────

/** The brief as Markdown: only the questions that have an answer. */
export function briefMarkdown(brief: ClientBrief): string {
  const sent = brief.submittedAt ? ` (sent ${brief.submittedAt})` : '';
  const lines = [`# Brief: ${brief.project.name}`, '', `Status: ${brief.status}${sent}`, ''];
  for (const [key, label] of QUESTIONS) {
    const answer = brief.answers[key];
    if (answer) lines.push(`## ${label}`, '', answer, '');
  }
  return lines.join('\n');
}

// ── Draft ─────────────────────────────────────────────────────────────────────────────────────

/** Runs git without a shell, in the current folder; its own message when it fails. */
async function git(...args: string[]): Promise<string> {
  try {
    return (await execute('git', args, { maxBuffer: 64 * 1024 * 1024 })).stdout;
  } catch (error) {
    const { code, stderr } = error as { code?: unknown; stderr?: string };
    if (code === 'ENOENT') throw new CommandError("git isn't installed (or isn't in the PATH).");
    throw new CommandError(stderr?.trim() || (error as Error).message);
  }
}

/** The subjects of the commits after `since` (every one without it), oldest first, no merges. */
async function subjectsSince(since: string): Promise<string[]> {
  let range = 'HEAD';
  if (since) {
    // Resolved to a commit id first: a ref never reaches `git log`, nor is ever read as an option.
    const commit = since.startsWith('-')
      ? ''
      : await git('rev-parse', '--verify', '--quiet', `${since}^{commit}`).catch(() => '');
    if (!commit) throw new CommandError(`There is no commit, tag or branch "${since}" here.`);
    range = `${commit.trim()}..HEAD`;
  }
  const log = await git('log', '--no-merges', '--reverse', '--pretty=%s', range, '--');
  return log === '' ? [] : log.replace(/\n$/, '').split('\n');
}

/**
 * The draft's text: a line per commit subject, without its Conventional Commit prefix
 * ("feat(ui): ") and capitalised. A first version for the client, to be reworded in the review.
 */
export function draftBody(subjects: string[]): string {
  return subjects
    .map((subject) => subject.replace(/^[a-z]+(\([^)]*\))?!?: /, ''))
    .map((text) => `- ${text.replace(/^./u, (first) => first.toUpperCase())}`)
    .join('\n');
}

/** The request: a version makes it a release, which the API only takes with its environment. */
export function draftPayload(title: string, body: string, env: Env): ClientDraft {
  const { CODEQLICK_VERSION: version, CODEQLICK_ENVIRONMENT: environment } = env;
  return {
    title,
    body,
    ...(version ? { version, environment: environment ?? '' } : {}),
    ...(env.CODEQLICK_URL ? { url: env.CODEQLICK_URL } : {}),
  };
}

async function draft(args: string[], env: Env): Promise<void> {
  const [title = '', ref] = takes(args, 1, 1, 'codeqlick client draft "<title>" [since-ref]');
  const since = ref || (await git('describe', '--tags', '--abbrev=0').catch(() => '')).trim();
  const subjects = await subjectsSince(since);
  if (subjects.length === 0)
    throw new CommandError(`No commits since ${since || 'the start'}: nothing to send.`);
  const payload = draftPayload(title, draftBody(subjects), env);
  if (env.DRY_RUN === '1') return print(payload);
  await releaseApi(env).createClientDraft(payload);
  console.log("Draft sent: review it on the project's page in the Codeqlick admin panel.");
}

// ── Tasks ─────────────────────────────────────────────────────────────────────────────────────

const ESCAPES: Record<string, string> = { '\\': '\\\\', '\t': '\\t', '\n': '\\n', '\r': '\\r' };

/** A task as a line of tab-separated values: id, status, title and the request it came from. */
export function taskLine(task: ClientTask): string {
  const request = task.ticket ? `(request #${task.ticket.number})` : '';
  return [task.id, task.status, task.title, request]
    .map((value) => value.replace(/[\\\t\n\r]/g, (char) => ESCAPES[char] ?? char))
    .join('\t');
}

async function tasks(args: string[], env: Env): Promise<void> {
  const [first, ...rest] = args;
  const action = first || 'list';
  const usage = `codeqlick client tasks ${action}`;
  switch (action) {
    case 'list':
    case 'all': {
      takes(rest, 0, 0, usage);
      for (const task of await releaseApi(env).clientTasks(action === 'list'))
        console.log(taskLine(task));
      return;
    }
    case 'show': {
      const [id] = takes(rest, 1, 0, `${usage} <id>`);
      const task = (await releaseApi(env).clientTasks(false)).find((t) => t.id === id);
      if (!task) throw new CommandError(`There is no task "${id}" in the project.`);
      return print(task);
    }
    case 'start':
    case 'done': {
      const [id = ''] = takes(rest, 1, 0, `${usage} <id>`);
      const status = action === 'done' ? 'DONE' : 'IN_PROGRESS';
      const task = await releaseApi(env).setClientTaskStatus(id, status);
      console.log(`${task.status}\t${task.title}`);
      return;
    }
    case 'add': {
      const [title = '', details] = takes(rest, 1, 1, `${usage} "<title>" ["<details>"]`);
      const task = await releaseApi(env).createClientTask(title, details || undefined);
      console.log(`${task.id}\t${task.title}`);
      return;
    }
    default:
      throw new CommandError(`Unknown action "${action}": codeqlick client tasks ${TASK_ACTIONS}`);
  }
}

// ── Command ───────────────────────────────────────────────────────────────────────────────────

export async function client(
  args: string[],
  options: { json?: boolean; token?: string },
  env: Env = process.env,
): Promise<void> {
  // Arguments stay in the shell's history and in the list of processes (and errors repeat them).
  if (options.token !== undefined || args.some((arg) => arg.startsWith('cqr_')))
    throw new CommandError(
      'The release key is never an argument: set it in CODEQLICK_RELEASE_KEY instead.',
    );
  const [action, ...rest] = args;
  try {
    switch (action) {
      case 'brief': {
        takes(rest, 0, 0, 'codeqlick client brief [--json]');
        const brief = await releaseApi(env).clientBrief();
        return options.json ? print(brief) : console.log(briefMarkdown(brief));
      }
      case 'draft':
        return await draft(rest, env);
      case 'tasks':
        return await tasks(rest, env);
      case undefined:
        throw new CommandError(`Usage: codeqlick client ${ACTIONS}. Run codeqlick --help.`);
      default:
        throw new CommandError(`Unknown action "${action}": codeqlick client ${ACTIONS}`);
    }
  } catch (error) {
    // Not the session's 401: `codeqlick login` wouldn't fix it.
    if (error instanceof ApiError && error.status === 401)
      throw new CommandError(
        'The API refused the release key: check CODEQLICK_RELEASE_KEY (Admin → project).',
      );
    throw error;
  }
}
