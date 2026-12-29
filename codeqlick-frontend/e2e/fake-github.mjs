// A small fake of the parts of GitHub's API that Cloud's API calls (architecture 9, "The main path
// of Cloud"). The API is pointed at it with CLOUD_GITHUB_API_URL and CLOUD_GITHUB_URL; nothing here is real.
//
//   node e2e/fake-github.mjs            (port FAKE_GITHUB_PORT, default 4300, on 127.0.0.1)
//
// The browser test registers its own installation and repository (POST /__register), and reads
// what the API reported back (GET /__reports).
import { createServer } from 'node:http';

const PORT = Number(process.env.FAKE_GITHUB_PORT ?? 4300);
const installations = new Map(); // id -> { id, login, repos: [{ id, fullName }] }
const reports = []; // statuses and comments the API posted

const PACKAGE_JSON = JSON.stringify({ name: 'fake-site', scripts: { build: 'node build.mjs' } });

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

/** The installation a token `ghs_fake_<id>` was made for. */
function byToken(req) {
  const match = /^token ghs_fake_(\d+)$/.exec(req.headers.authorization ?? '');
  return match ? installations.get(Number(match[1])) : undefined;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`);
  const path = url.pathname;
  const method = req.method ?? 'GET';
  let match;

  if (method === 'POST' && path === '/__register') {
    const body = await readBody(req);
    installations.set(body.installationId, {
      id: body.installationId,
      login: body.login,
      repos: [{ id: body.repoId, fullName: body.fullName }],
    });
    return json(res, 200, { ok: true });
  }
  if (method === 'GET' && path === '/__reports') return json(res, 200, { items: reports });

  if ((match = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(path)) && method === 'POST') {
    if (!(req.headers.authorization ?? '').startsWith('Bearer ey')) return json(res, 401, {});
    const installation = installations.get(Number(match[1]));
    if (!installation) return json(res, 404, {});
    const body = await readBody(req);
    const wanted = body.repository_ids;
    const repos = installation.repos.filter((r) => !wanted || wanted.includes(r.id));
    if (wanted && repos.length === 0) return json(res, 422, {});
    return json(res, 201, {
      token: `ghs_fake_${installation.id}`,
      repositories: repos.map((r) => ({ id: r.id, full_name: r.fullName })),
    });
  }
  if ((match = /^\/app\/installations\/(\d+)$/.exec(path)) && method === 'GET') {
    const installation = installations.get(Number(match[1]));
    if (!installation) return json(res, 404, {});
    return json(res, 200, {
      account: { login: installation.login, type: 'Organization' },
      suspended_at: null,
    });
  }
  if (method === 'POST' && path === '/login/oauth/access_token') {
    const body = await readBody(req);
    return json(
      res,
      200,
      body.code === 'e2e-fake-code'
        ? { access_token: 'ghu_fake' }
        : { error: 'bad_verification_code' },
    );
  }
  if (method === 'GET' && path === '/user/installations') {
    if (req.headers.authorization !== 'Bearer ghu_fake') return json(res, 401, {});
    return json(res, 200, {
      installations: [...installations.values()].map((i) => ({ id: i.id })),
    });
  }

  const installation = byToken(req);
  if (!installation) return json(res, 401, { message: 'Bad credentials' });
  const repo = installation.repos[0];

  if (method === 'GET' && path === '/installation/repositories') {
    return json(res, 200, {
      repositories: installation.repos.map((r) => ({
        id: r.id,
        full_name: r.fullName,
        default_branch: 'main',
        private: true,
      })),
    });
  }
  const prefix = `/repos/${repo.fullName}`;
  if (method === 'GET' && path.startsWith(`${prefix}/branches/`)) {
    return json(res, 200, {
      commit: { sha: 'a'.repeat(40), commit: { message: 'Manual build', author: { name: 'Ada' } } },
    });
  }
  if (method === 'GET' && path === `${prefix}/contents`) {
    return json(res, 200, [{ name: 'package.json', type: 'file', size: PACKAGE_JSON.length }]);
  }
  if (method === 'GET' && path === `${prefix}/contents/package.json`) {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    return res.end(PACKAGE_JSON);
  }
  if (method === 'GET' && path.startsWith(`${prefix}/contents/`)) return json(res, 404, {});
  if (method === 'POST' && path.startsWith(`${prefix}/statuses/`)) {
    const body = await readBody(req);
    reports.push({ kind: 'status', sha: path.split('/').pop(), state: body.state });
    return json(res, 201, {});
  }
  if (method === 'POST' && /\/issues\/\d+\/comments$/.test(path)) {
    reports.push({ kind: 'comment' });
    return json(res, 201, { id: 1 });
  }
  return json(res, 404, { message: `The fake GitHub has no ${method} ${path}` });
});

server.listen(PORT, '127.0.0.1', () => console.log(`Fake GitHub on 127.0.0.1:${PORT}`));
