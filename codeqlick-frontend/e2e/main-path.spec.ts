import { execFileSync } from 'node:child_process';
import { createHmac, randomInt } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type APIRequestContext } from '@playwright/test';
import { adminHeaders, API_URL, runTag, signIn } from './helpers';

/*
 * The path every customer of Cloud takes first, in the browser (architecture 9, "The main path of
 * Cloud"): sign in, create a team, create a project, connect a GitHub repository, push, the build,
 * the deployment and the site answering. What is real and what is faked is in that section: GitHub
 * is e2e/fake-github.mjs, the build server is this test calling the agent's endpoints, and Nginx
 * is the small static server below. It needs the API's CLOUD_ROOT (E2E_CLOUD_ROOT here) and the
 * fake GitHub running (FAKE_GITHUB_URL); without them it skips locally and fails in CI.
 */
const ROOT = process.env.E2E_CLOUD_ROOT;
const FAKE_GITHUB = process.env.FAKE_GITHUB_URL ?? 'http://127.0.0.1:4300';
const DOMAIN = process.env.E2E_HOSTING_DOMAIN ?? 'e2e.codeqlick.test';
// Obviously fake values, the same ones the E2E workflow gives the API.
const WEBHOOK_SECRET = process.env.E2E_GITHUB_WEBHOOK_SECRET ?? 'e2e-fake-webhook-secret';
const BUILDER_TOKEN = process.env.E2E_BUILDER_TOKEN ?? 'e2e-fake-builder-token';

const sha = (n: number) => n.toString(16).padStart(40, 'c');

/** The role of Nginx: files of `hosts/<label>` answered by Host, at an address of its own. */
function startStaticServer(root: string): Promise<Server> {
  const server = createServer((req, res) => {
    const label = (req.headers.host ?? '').replace(`.${DOMAIN}`, '');
    try {
      const body = readFileSync(join(root, 'hosts', label, 'index.html'));
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end('nothing here');
    }
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

/** GETs the site as the browser would at `host`, through the stand-in server. */
function fetchSite(server: Server, host: string): Promise<{ status: number; body: string }> {
  const { port } = server.address() as AddressInfo;
  return new Promise((resolve, reject) => {
    httpRequest({ host: '127.0.0.1', port, path: '/', headers: { Host: host } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    })
      .on('error', reject)
      .end();
  });
}

/** An output folder with one page, packed as the agent uploads it. */
function bundleOf(html: string): Buffer {
  const dir = mkdtempSync(join(tmpdir(), 'cq-main-path-'));
  try {
    writeFileSync(join(dir, 'index.html'), html);
    const file = join(dir, '..', `${dir.split(/[\\/]/).pop()}.tar.gz`);
    execFileSync('tar', ['-czf', file, '-C', dir, '.']);
    const bytes = readFileSync(file);
    rmSync(file, { force: true });
    return bytes;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function push(
  request: APIRequestContext,
  ids: { installation: number; repo: number },
  repoName: string,
  n: number,
  message: string,
) {
  const raw = JSON.stringify({
    ref: 'refs/heads/main',
    after: sha(n),
    deleted: false,
    head_commit: { message, author: { name: 'Ada' } },
    repository: { id: ids.repo, full_name: repoName },
    installation: { id: ids.installation },
  });
  const response = await request.post(`${API_URL}/cloud/github/webhook`, {
    headers: {
      'Content-Type': 'application/json',
      'X-GitHub-Event': 'push',
      'X-GitHub-Delivery': `e2e-${runTag()}-${n}`,
      'X-Hub-Signature-256': `sha256=${createHmac('sha256', WEBHOOK_SECRET).update(raw).digest('hex')}`,
    },
    data: raw,
  });
  expect(response.status()).toBe(202);
}

/** The build server's side: waits for the queued build, claims it and returns it. */
async function claim(request: APIRequestContext, commit: string) {
  const builder = { Authorization: `Bearer ${BUILDER_TOKEN}` };
  let job: { id: string; commit: string } | undefined;
  await expect
    .poll(
      async () => {
        const response = await request.post(`${API_URL}/cloud/builder/claim`, {
          headers: builder,
          data: { builder: 'e2e-main-path' },
        });
        if (response.status() === 200) {
          job = ((await response.json()) as { build: { id: string; commit: string } }).build;
        }
        return response.status();
      },
      { message: 'the push should queue a build', timeout: 20_000 },
    )
    .toBe(200);
  expect(job!.commit).toBe(commit);
  return { id: job!.id, builder };
}

test('a customer goes from signing in to a site that answers, and a failed build changes nothing', async ({
  page,
  request,
  baseURL,
}) => {
  test.skip(
    !ROOT && !process.env.CI,
    "Set E2E_CLOUD_ROOT (the API's CLOUD_ROOT) and start e2e/fake-github.mjs",
  );
  expect(ROOT, 'E2E_CLOUD_ROOT is missing').toBeTruthy();
  const tag = runTag();
  const user = { email: `e2e-main-${tag}@codeqlick.test`, password: `main-path-${tag}-pass-0` };
  const team = `e2e-mp-${tag}`;
  const slug = `site-${tag}`;
  const address = `${slug}.${DOMAIN}`;
  const ids = {
    installation: 5_000_000 + randomInt(1_000_000),
    repo: 9_000_000 + randomInt(1_000_000),
  };
  const repoName = `e2e-org/main-path-${tag}`;
  const first = `Primera portada ${tag}`;
  const second = `Portada rota ${tag}`;

  const created = await request.post(`${API_URL}/admin/users`, {
    headers: adminHeaders(),
    data: { ...user, name: `Ada ${tag}`, role: 'CLIENT', locale: 'es' },
  });
  expect(created.ok()).toBeTruthy();
  const userId = ((await created.json()) as { id: string }).id;
  const site = await startStaticServer(ROOT!);

  try {
    // The fake GitHub knows this installation and repository.
    const registered = await request.post(`${FAKE_GITHUB}/__register`, {
      data: {
        installationId: ids.installation,
        repoId: ids.repo,
        fullName: repoName,
        login: 'e2e-org',
      },
    });
    expect(registered.ok()).toBeTruthy();

    // ── Sign in and create the team, accepting the terms.
    await signIn(page, user);
    await page.goto('/es/console');
    await page.getByLabel('Nombre', { exact: true }).fill(`Equipo ${tag}`);
    await page.getByLabel('Dirección').fill(team);
    await page.getByLabel('Acepto las condiciones de uso de la plataforma').check();
    await page.getByRole('button', { name: 'Crear equipo' }).click();
    await expect(page).toHaveURL(new RegExp(`/es/console/${team}$`));

    // ── Create the project.
    const form = page.getByRole('region', { name: 'Nuevo proyecto' });
    await form.getByLabel('Nombre', { exact: true }).fill(`Sitio ${tag}`);
    await form.getByLabel('Dirección').fill(slug);
    await form.getByRole('button', { name: 'Crear proyecto' }).click();
    await expect(page).toHaveURL(new RegExp(`/es/console/${team}/${slug}$`));
    await expect(page.getByText(address).first()).toBeVisible();

    // ── Connect GitHub. The install page of github.com is answered here: GitHub would send the
    // person back to the setup address with the state the console asked for.
    await page.goto(`/es/console/${team}/${slug}?tab=git`);
    await page.route('https://github.com/**', async (route) => {
      const state = new URL(route.request().url()).searchParams.get('state') ?? '';
      const back = new URL('/es/github/setup', baseURL);
      back.searchParams.set('installation_id', String(ids.installation));
      back.searchParams.set('code', 'e2e-fake-code');
      back.searchParams.set('state', state);
      await route.fulfill({ status: 302, headers: { location: back.toString() } });
    });
    await page.getByRole('button', { name: 'Conectar GitHub' }).click();
    await expect(page.getByText('GitHub está conectado.')).toBeVisible();
    await page.getByLabel('Repositorio', { exact: true }).selectOption({ label: repoName });
    // The settings suggested from the repository, so they don't land after the save.
    await expect(page.getByText('Ningún framework detectado')).toBeVisible();
    await page.getByRole('button', { name: 'Guardar', exact: true }).click();
    await expect(page.getByText('Guardado.')).toBeVisible();
    await expect(page.getByText(repoName).first()).toBeVisible();

    // ── A push queues a build.
    await push(request, ids, repoName, 1, first);
    await page.goto(`/es/console/${team}/${slug}?tab=builds`);
    await expect(page.getByText(first)).toBeVisible();
    await expect(page.getByText('En cola')).toBeVisible();

    // ── The build server claims it, logs and uploads the output.
    const one = await claim(request, sha(1));
    const log = await request.post(`${API_URL}/cloud/builder/builds/${one.id}/log`, {
      headers: one.builder,
      data: { text: `npm ci\nbuilt ${tag}\n` },
    });
    expect(log.status()).toBe(204);
    await page.goto(`/es/console/${team}/${slug}/builds/1`);
    await expect(page.getByText('Compilando')).toBeVisible();
    const html = `<!doctype html><h1>Hola ${tag}</h1>`;
    const finished = await request.post(`${API_URL}/cloud/builder/builds/${one.id}/finish`, {
      headers: one.builder,
      multipart: {
        status: 'succeeded',
        bundle: { name: 'bundle.tar.gz', mimeType: 'application/gzip', buffer: bundleOf(html) },
      },
    });
    expect(finished.status()).toBe(204);

    // ── The build is done and the deployment is published.
    await expect(page.getByText('Lista')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(`built ${tag}`)).toBeVisible();
    await page.goto(`/es/console/${team}/${slug}`);
    await expect(page.getByText(address).first()).toBeVisible();
    await expect(page.getByText('Publicado').first()).toBeVisible();

    // ── The site answers at its address.
    expect(await fetchSite(site, address)).toEqual({ status: 200, body: html });

    // GitHub was told: pending when queued, success when published.
    await expect
      .poll(async () => {
        const reports = (await (await request.get(`${FAKE_GITHUB}/__reports`)).json()) as {
          items: Array<{ kind: string; sha?: string; state?: string }>;
        };
        return reports.items.filter((r) => r.sha === sha(1)).map((r) => r.state);
      })
      .toEqual(expect.arrayContaining(['pending', 'success']));

    // ── A failure the customer will meet: the next push's build fails.
    await push(request, ids, repoName, 2, second);
    const two = await claim(request, sha(2));
    await request.post(`${API_URL}/cloud/builder/builds/${two.id}/log`, {
      headers: two.builder,
      data: { text: `npm ci\nError: build failed ${tag}\n` },
    });
    const failed = await request.post(`${API_URL}/cloud/builder/builds/${two.id}/finish`, {
      headers: two.builder,
      multipart: { status: 'failed', error: `npm run build exited with 1 (${tag})` },
    });
    expect(failed.status()).toBe(204);
    await page.goto(`/es/console/${team}/${slug}/builds/2`);
    await expect(page.getByText('Fallida').first()).toBeVisible();
    await expect(page.getByText(`Error: build failed ${tag}`)).toBeVisible();
    await expect(page.getByText(`npm run build exited with 1 (${tag})`)).toBeVisible();
    await page.goto(`/es/console/${team}/${slug}?tab=builds`);
    await expect(page.getByText(second)).toBeVisible();

    // What was published stays published.
    expect(await fetchSite(site, address)).toEqual({ status: 200, body: html });
    await page.goto(`/es/console/${team}/${slug}`);
    await expect(page.getByText('Publicado').first()).toBeVisible();
    await expect
      .poll(async () => {
        const reports = (await (await request.get(`${FAKE_GITHUB}/__reports`)).json()) as {
          items: Array<{ sha?: string; state?: string }>;
        };
        return reports.items.filter((r) => r.sha === sha(2)).map((r) => r.state);
      })
      .toContain('failure');
  } finally {
    site.close();
    // The team (with the project, its files and the builds), then the account.
    const token = (await page.context().cookies()).find((c) => c.name === 'cq_at')?.value;
    if (token) {
      await request
        .delete(`${API_URL}/cloud/teams/${team}`, { headers: { Authorization: `Bearer ${token}` } })
        .catch(() => undefined);
    }
    await request
      .delete(`${API_URL}/admin/users/${userId}`, { headers: adminHeaders() })
      .catch(() => undefined);
  }
});
