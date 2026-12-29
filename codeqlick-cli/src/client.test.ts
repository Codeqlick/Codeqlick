import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import type { ClientBrief, ClientTask } from './api.ts';
import { main } from './cli.ts';
import { briefMarkdown, draftBody, draftPayload, taskLine } from './client.ts';

const KEY = 'cqr_' + 'K'.repeat(43);
const VARIABLES = [
  'CODEQLICK_RELEASE_KEY',
  'CODEQLICK_API',
  'CODEQLICK_API_URL',
  'CODEQLICK_VERSION',
  'CODEQLICK_ENVIRONMENT',
  'CODEQLICK_URL',
  'DRY_RUN',
];

const brief: ClientBrief = {
  project: { id: 'p-1', name: 'Panadería Sol' },
  status: 'SUBMITTED',
  answers: { deadline: '2027-02-01', goals: 'Sell more bread', business: 'A bakery', other: '' },
  requestedAt: '2026-12-01T09:00:00.000Z',
  submittedAt: '2026-12-02T10:00:00.000Z',
  updatedAt: '2026-12-02T10:00:00.000Z',
};
const open: ClientTask = {
  id: 't-1',
  title: 'Change the opening hours',
  description: 'Closed on Mondays',
  status: 'TODO',
  ticket: { id: 'r-1', number: 12 },
};
const done: ClientTask = { ...open, id: 't-2', title: 'New logo', status: 'DONE', ticket: null };

interface Call {
  method: string | undefined;
  url: string | undefined;
  authorization: string | undefined;
  body: unknown;
}
const calls: Call[] = [];
const server = createServer(async (req, res) => {
  let text = '';
  for await (const chunk of req) text += chunk;
  const body = text ? (JSON.parse(text) as Record<string, string>) : undefined;
  const { method, url } = req;
  calls.push({ method, url, authorization: req.headers.authorization, body });
  const send = (status: number, data: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(data));
  };
  if (req.headers.authorization !== `Bearer ${KEY}`)
    return send(401, { detail: 'Unknown release key' });
  if (url === '/v1/brief') return send(200, brief);
  if (url === '/v1/drafts' && body?.environment === '')
    return send(400, { errors: [{ path: 'environment', message: 'Invalid option' }] });
  if (url === '/v1/drafts') return send(201, { id: 'd-1' });
  if (url === '/v1/tasks?status=open') return send(200, [open]);
  if (url === '/v1/tasks' && method === 'GET') return send(200, [open, done]);
  if (url === '/v1/tasks') return send(201, { ...open, id: 't-3', title: body?.title });
  if (url === '/v1/tasks/t-1' && method === 'PATCH')
    return send(200, { ...open, status: body?.status });
  return send(404, { detail: 'Task not found' });
});

const start = process.cwd();
const work = mkdtempSync(join(tmpdir(), 'codeqlick-client-'));
const git = (...args: string[]) => execFileSync('git', args, { cwd: work, stdio: 'pipe' });
const commit = (message: string) => git('commit', '--allow-empty', '-m', message);

before(async () => {
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  // A signed-in session (saved and in the environment) that these commands must not touch.
  mkdirSync(join(work, 'config', 'codeqlick'), { recursive: true });
  writeFileSync(
    join(work, 'config', 'codeqlick', 'config.json'),
    JSON.stringify({ token: 'cqk_saved', apiUrl: 'http://127.0.0.1:1/session' }),
  );
  process.env.XDG_CONFIG_HOME = join(work, 'config');
  process.env.CODEQLICK_TOKEN = 'cqk_session';
  // The machine's own git settings (signing, hooks) stay out of the test repository.
  writeFileSync(
    join(work, 'gitconfig'),
    '[user]\n\tname = Test\n\temail = test@example.com\n[init]\n\tdefaultBranch = main\n',
  );
  process.env.GIT_CONFIG_GLOBAL = join(work, 'gitconfig');
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  git('init');
  process.chdir(work);
});
beforeEach(() => {
  calls.length = 0;
  for (const name of VARIABLES) delete process.env[name];
  process.env.CODEQLICK_API = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  process.env.CODEQLICK_RELEASE_KEY = KEY;
});
after(() => {
  server.close();
  process.chdir(start);
  rmSync(work, { recursive: true, force: true });
});

/** Runs `codeqlick client`, capturing its output; the key must never be in it. */
async function run(...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const { log, error } = console;
  console.log = (...parts: unknown[]) => void out.push(parts.join(' '));
  console.error = (...parts: unknown[]) => void err.push(parts.join(' '));
  try {
    const code = await main(['client', ...args]);
    const result = { code, out: out.join('\n'), err: err.join('\n') };
    assert.doesNotMatch(result.out + result.err, /cqr_K/);
    return result;
  } finally {
    console.log = log;
    console.error = error;
  }
}

test('client brief prints the answered questions in the portal order', async () => {
  const result = await run('brief');
  assert.equal(result.code, 0);
  assert.equal(
    result.out,
    [
      '# Brief: Panadería Sol',
      '',
      'Status: SUBMITTED (sent 2026-12-02T10:00:00.000Z)',
      '',
      '## What the business does',
      '',
      'A bakery',
      '',
      '## Goals',
      '',
      'Sell more bread',
      '',
      '## Target date',
      '',
      '2027-02-01',
      '',
    ].join('\n'),
  );
  assert.equal(
    briefMarkdown({ ...brief, status: 'NONE', answers: {}, submittedAt: null }),
    '# Brief: Panadería Sol\n\nStatus: NONE\n',
  );
});

test('client brief --json prints the API answer', async () => {
  const result = await run('brief', '--json');
  assert.equal(result.code, 0);
  assert.deepEqual(JSON.parse(result.out), brief);
});

test('only the release key is sent, never the session', async () => {
  await run('brief');
  await run('tasks');
  assert.deepEqual(
    calls.map((call) => call.authorization),
    [`Bearer ${KEY}`, `Bearer ${KEY}`],
  );
});

test('without the release key nothing is sent, even when signed in', async () => {
  for (const value of [undefined, '', '  ']) {
    if (value === undefined) delete process.env.CODEQLICK_RELEASE_KEY;
    else process.env.CODEQLICK_RELEASE_KEY = value;
    for (const args of [['brief'], ['tasks'], ['tasks', 'done', 't-1'], ['tasks', 'add', 'x']]) {
      const result = await run(...args);
      assert.equal(result.code, 1);
      assert.match(result.err, /Set CODEQLICK_RELEASE_KEY/);
    }
  }
  assert.deepEqual(calls, []);
});

test('a key that cannot be a header is refused without repeating it', async () => {
  process.env.CODEQLICK_RELEASE_KEY = `${KEY}\n${KEY}`;
  const result = await run('brief');
  assert.equal(result.code, 1);
  assert.match(result.err, /isn't a release key/);
  assert.deepEqual(calls, []);
});

test('a 401 is about the release key, not about signing in', async () => {
  process.env.CODEQLICK_RELEASE_KEY = 'cqr_wrong';
  const result = await run('tasks');
  assert.equal(result.code, 1);
  assert.match(result.err, /refused the release key/);
  assert.doesNotMatch(result.err, /login|cqr_wrong/);
});

test('the key is never taken as an argument', async () => {
  for (const args of [['brief', '--token', KEY], ['tasks', KEY], [KEY]]) {
    const result = await run(...args);
    assert.equal(result.code, 1);
    assert.match(result.err, /never an argument/);
  }
  assert.deepEqual(calls, []);
});

test('CODEQLICK_API_URL works too, and CODEQLICK_API wins', async () => {
  const good = process.env.CODEQLICK_API;
  process.env.CODEQLICK_API_URL = 'http://127.0.0.1:1';
  assert.equal((await run('brief')).code, 0);
  delete process.env.CODEQLICK_API;
  process.env.CODEQLICK_API_URL = `${good}/`;
  assert.equal((await run('brief')).code, 0);
});

test('client tasks lists the open tasks, and all lists every one', async () => {
  const line = 't-1\tTODO\tChange the opening hours\t(request #12)';
  for (const args of [['tasks'], ['tasks', 'list']]) {
    const result = await run(...args);
    assert.equal(result.code, 0);
    assert.equal(result.out, line);
  }
  assert.equal((await run('tasks', 'all')).out, `${line}\nt-2\tDONE\tNew logo\t`);
  assert.deepEqual(
    calls.map((call) => call.url),
    ['/v1/tasks?status=open', '/v1/tasks?status=open', '/v1/tasks'],
  );
});

test('a task stays on one line whatever its title has', () => {
  assert.equal(
    taskLine({ ...done, title: 'a\tb\nc\\d' }),
    ['t-2', 'DONE', 'a\\tb\\nc\\\\d', ''].join('\t'),
  );
});

test('client tasks show prints one task, or fails when there is none', async () => {
  assert.deepEqual(JSON.parse((await run('tasks', 'show', 't-2')).out), done);
  const missing = await run('tasks', 'show', 't-9');
  assert.equal(missing.code, 1);
  assert.match(missing.err, /no task "t-9"/);
});

test('client tasks start and done change the status', async () => {
  assert.equal((await run('tasks', 'start', 't-1')).out, 'IN_PROGRESS\tChange the opening hours');
  assert.equal((await run('tasks', 'done', 't-1')).out, 'DONE\tChange the opening hours');
  assert.deepEqual(
    calls.map(({ method, url, body }) => ({ method, url, body })),
    [
      { method: 'PATCH', url: '/v1/tasks/t-1', body: { status: 'IN_PROGRESS' } },
      { method: 'PATCH', url: '/v1/tasks/t-1', body: { status: 'DONE' } },
    ],
  );
  const missing = await run('tasks', 'done', '../brief');
  assert.equal(missing.code, 1);
  assert.equal(missing.err, 'Task not found');
  assert.equal(calls.at(-1)?.url, '/v1/tasks/..%2Fbrief');
});

test('client tasks add sends the details only when there are some', async () => {
  assert.equal((await run('tasks', 'add', 'Fix the map')).out, 't-3\tFix the map');
  await run('tasks', 'add', 'Fix the map', '');
  await run('tasks', 'add', 'Fix the map', 'It shows the old street');
  assert.deepEqual(
    calls.map((call) => call.body),
    [
      { title: 'Fix the map' },
      { title: 'Fix the map' },
      { title: 'Fix the map', description: 'It shows the old street' },
    ],
  );
});

test('wrong arguments print the usage and send nothing', async () => {
  const wrong: Array<[string[], RegExp]> = [
    [[], /Usage: codeqlick client brief, draft or tasks/],
    [['constructor'], /Unknown action "constructor"/],
    [['brief', 'extra'], /Usage: codeqlick client brief/],
    [['draft'], /Usage: codeqlick client draft "<title>" \[since-ref\]/],
    [['draft', ''], /Usage: codeqlick client draft/],
    [['draft', 'New', 'main', 'menu'], /Usage: codeqlick client draft/],
    [['tasks', 'remove', 't-1'], /Unknown action "remove"/],
    [['tasks', 'list', 't-1'], /Usage: codeqlick client tasks list/],
    [['tasks', 'show'], /Usage: codeqlick client tasks show <id>/],
    [['tasks', 'start'], /Usage: codeqlick client tasks start <id>/],
    [['tasks', 'done', ''], /Usage: codeqlick client tasks done <id>/],
    [['tasks', 'add'], /Usage: codeqlick client tasks add "<title>"/],
    [['tasks', 'add', 'Fix', 'the', 'map'], /Usage: codeqlick client tasks add/],
  ];
  for (const [args, message] of wrong) {
    const result = await run(...args);
    assert.equal(result.code, 1, args.join(' '));
    assert.match(result.err, message);
  }
  assert.deepEqual(calls, []);
});

test('the draft text drops the commit prefixes and capitalises', () => {
  assert.equal(
    draftBody(['feat(ui): new menu', 'fix!: ñandú photo', 'Update: hours', 'plain "text" $(id)']),
    '- New menu\n- Ñandú photo\n- Update: hours\n- Plain "text" $(id)',
  );
});

test('a version makes the draft a release', () => {
  assert.deepEqual(draftPayload('T', 'B', { CODEQLICK_ENVIRONMENT: 'STAGING' }), {
    title: 'T',
    body: 'B',
  });
  assert.deepEqual(
    draftPayload('T', 'B', {
      CODEQLICK_VERSION: 'v1.2.0',
      CODEQLICK_ENVIRONMENT: 'STAGING',
      CODEQLICK_URL: 'https://preview.example.com',
    }),
    {
      title: 'T',
      body: 'B',
      version: 'v1.2.0',
      environment: 'STAGING',
      url: 'https://preview.example.com',
    },
  );
});

test('client draft is built from the commits', async (t) => {
  const sent = () => calls.at(-1)?.body;

  await t.test('a repository without commits says so', async () => {
    const result = await run('draft', 'First');
    assert.equal(result.code, 1);
    assert.deepEqual(calls, []);
  });

  commit('feat: first page');
  git('checkout', '-b', 'side');
  commit('fix(menu): prices');
  git('checkout', 'main');
  commit('chore: tidy up');
  git('merge', '--no-ff', '-m', 'Merge the side branch', 'side');

  await t.test('without a tag it takes the whole history, without merges', async () => {
    const result = await run('draft', 'Catálogo terminado');
    assert.equal(result.code, 0, result.err);
    assert.equal(
      result.out,
      "Draft sent: review it on the project's page in the Codeqlick admin panel.",
    );
    const body = sent() as { title: string; body: string };
    assert.equal(body.title, 'Catálogo terminado');
    assert.deepEqual(body.body.split('\n').sort(), ['- First page', '- Prices', '- Tidy up']);
    assert.ok(body.body.startsWith('- First page'));
  });

  git('tag', 'v1.0.0');
  await t.test('nothing since the latest tag is an error', async () => {
    const result = await run('draft', 'Again');
    assert.equal(result.code, 1);
    assert.equal(result.err, 'No commits since v1.0.0: nothing to send.');
    assert.deepEqual(calls, []);
  });

  commit('feat: contact form');
  commit('fix: map');
  await t.test('it starts at the latest tag, or at the ref given', async () => {
    await run('draft', 'Contact');
    assert.deepEqual(sent(), { title: 'Contact', body: '- Contact form\n- Map' });
    await run('draft', 'Contact', '');
    assert.deepEqual(sent(), { title: 'Contact', body: '- Contact form\n- Map' });
    await run('draft', 'Map', 'HEAD~1');
    assert.deepEqual(sent(), { title: 'Map', body: '- Map' });
  });

  await t.test('DRY_RUN prints the request and needs no key', async () => {
    process.env.DRY_RUN = '1';
    process.env.CODEQLICK_URL = 'https://preview.example.com';
    delete process.env.CODEQLICK_RELEASE_KEY;
    const result = await run('draft', 'Map', 'HEAD~1');
    assert.equal(result.code, 0);
    assert.deepEqual(JSON.parse(result.out), {
      title: 'Map',
      body: '- Map',
      url: 'https://preview.example.com',
    });
    assert.deepEqual(calls, []);
  });

  await t.test('without the key it is not sent', async () => {
    delete process.env.CODEQLICK_RELEASE_KEY;
    const result = await run('draft', 'Map', 'HEAD~1');
    assert.equal(result.code, 1);
    assert.match(result.err, /Set CODEQLICK_RELEASE_KEY/);
  });

  await t.test('a version without its environment is refused by the API', async () => {
    process.env.CODEQLICK_VERSION = 'v1.1.0';
    const result = await run('draft', 'Map');
    assert.equal(result.code, 1);
    assert.match(result.err, /environment: Invalid option/);
  });

  await t.test('a ref is never an option, a command or a range', async () => {
    for (const ref of ['--output=leak', '$(touch leak)', '; touch leak', 'nope', 'HEAD..HEAD~1']) {
      const result = await run('draft', '--', 'Title', ref);
      assert.equal(result.code, 1);
      assert.match(result.err, /There is no commit, tag or branch/);
    }
    assert.deepEqual(calls, []);
    assert.equal(git('status', '--porcelain', '--', 'leak').toString(), '');
  });
});
