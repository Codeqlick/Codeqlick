// The site builder: builds managed client sites from the web-basica template and publishes them
// as releases under SITES_DIR/<slug>. Internal only (the API calls it inside the Docker network).
//
//   GET  /health            { ok: true }
//   GET  /presets           { presets: [{ key, content }] }: the demos, as starting content
//   POST /build             Bearer SITE_BUILDER_TOKEN; { slug, preset, domains, content }
//                           -> { ok: true, release, ms } or { ok: false, error }
//   DELETE /sites/:slug     Bearer; marks the site for removal (deploy/sites/sync-sites.sh)
//                           -> { ok: true, removed }
//   POST /drafts            Bearer; { slug, preset, content, base }: builds a draft's preview under
//                           the base path, kept apart from the releases -> { ok: true, ms } or error
//   GET  /drafts/:slug/*    Bearer; a file of that preview (the API streams it to the editor)
//   DELETE /drafts/:slug    Bearer; deletes that preview -> { ok: true }
//
// Images in the content are `file` names: `media/<name>` comes from the API's uploads (read-only
// mount), `menu-photos/<menuId>/<name>` from the Menu app's photos in the same mount (`menus/`),
// anything else from the preset's images. Builds run one at a time.
import { spawn } from 'node:child_process';
import { timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, cp, mkdir, readdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const TEMPLATE = process.env.TEMPLATE_DIR ?? '/app/web-basica';
const SITES = process.env.SITES_DIR ?? '/srv/codeqlick/sites';
const UPLOADS = process.env.UPLOADS_DIR ?? '/uploads';
const WORK = process.env.WORK_DIR ?? join(TEMPLATE, '.work');
const DRAFTS = process.env.DRAFTS_DIR ?? join(TEMPLATE, '.drafts');
const TOKEN = process.env.SITE_BUILDER_TOKEN ?? '';
const PORT = Number(process.env.PORT ?? 4100);
const KEEP_RELEASES = 5;
/**
 * A draft's preview holds copies of the site's photos, so it doesn't outlive them: after this long
 * it is deleted, and the editor builds it again when asked.
 */
const DRAFT_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
const BUILD_TIMEOUT_MS = 180_000;
export const PRESETS = [
  'peluqueria',
  'restaurante',
  'fisioterapia',
  'portfolio',
  'despacho',
  'comercio',
  'reformas',
  'general',
];

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
const DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const IMAGE = /^[\w-]{1,100}\.(?:jpe?g|png|webp|avif)$/i;
const BASE = /^\/site-draft\/[\w-]{16,64}$/;
/** A photo of the Menu app (architecture 4.20): the menu's id and the file, both UUIDs. */
const UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const MENU_PHOTO = new RegExp(`^menu-photos/(${UUID})/(${UUID}\\.webp)$`);
const TYPES = {
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  svg: 'image/svg+xml',
  webp: 'image/webp',
  avif: 'image/avif',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  woff2: 'font/woff2',
  woff: 'font/woff',
  xml: 'application/xml',
  txt: 'text/plain; charset=utf-8',
  json: 'application/json',
};

class BuildError extends Error {}

// A removal must win over every build or draft asked for before it, also one still running: each
// removal is numbered, and a job remembers the number there was when its request arrived.
let removalCount = 0;
const removedSites = new Map();
const removedDrafts = new Map();
const removedSince = (removals, slug, asked) => (removals.get(slug) ?? 0) > asked;
const SITE_REMOVED = 'The site was removed while it was being built';

const markForRemoval = (root) => writeFile(join(root, 'remove'), `${new Date().toISOString()}\n`);

/** Every image a site uses, so they can be copied next to its content. */
function imagesOf(content) {
  return [
    content.hero?.image,
    content.about?.image,
    ...(content.gallery?.images ?? []),
    ...(content.news?.posts ?? []).map((post) => post.photo),
    ...(content.menu?.categories ?? []).flatMap((category) =>
      (category.items ?? []).map((item) => item.photo),
    ),
  ].filter((image) => image && typeof image.file === 'string');
}

/** The name an image gets in the work folder, and where it is copied from. */
function imageSource(file, preset) {
  const photo = MENU_PHOTO.exec(file);
  if (photo) return { name: photo[2], source: join(UPLOADS, 'menus', photo[1], photo[2]) };
  const fromMedia = file.startsWith('media/');
  const name = fromMedia ? file.slice('media/'.length) : file;
  if (!IMAGE.test(name)) throw new BuildError(`Invalid image name: ${file}`);
  return {
    name,
    source: fromMedia ? join(UPLOADS, name) : join(TEMPLATE, 'examples', preset, 'images', name),
  };
}

/** Copies the images into the work folder; the content keeps only their names. */
async function copyImages(content, preset, imagesDir) {
  for (const image of imagesOf(content)) {
    const { name, source } = imageSource(image.file, preset);
    try {
      await copyFile(source, join(imagesDir, name));
    } catch {
      throw new BuildError(`Image not found: ${image.file}`);
    }
    image.file = name;
  }
}

function run(command, args, options) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    const keep = (chunk) => {
      output = (output + chunk.toString()).slice(-20_000);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const timer = setTimeout(() => child.kill('SIGKILL'), BUILD_TIMEOUT_MS);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, output });
    });
  });
}

/** Builds the content into the template's dist/ (under `base`, when given). */
async function compile(slug, preset, content, base) {
  const work = join(WORK, slug);
  await rm(work, { recursive: true, force: true });
  await mkdir(join(work, 'images'), { recursive: true });
  const site = structuredClone(content);
  await copyImages(site, preset, join(work, 'images'));
  await writeFile(join(work, 'site.ts'), `export default ${JSON.stringify(site, null, 2)};\n`);

  const dist = join(TEMPLATE, 'dist');
  await rm(dist, { recursive: true, force: true });
  const result = await run(join(TEMPLATE, 'node_modules', '.bin', 'astro'), ['build'], {
    cwd: TEMPLATE,
    env: {
      ...process.env,
      SITE_DIR: work,
      SITE_URL: content.url,
      SITE_BASE: base ?? '',
      ASTRO_TELEMETRY_DISABLED: '1',
    },
  });
  if (result.code !== 0) throw new BuildError(result.output.split('\n').slice(-25).join('\n'));
  return { dist, work };
}

/** A draft's preview (the portal's editor): built under `base`, never published. */
async function buildDraft({ slug, preset, content, base }, asked) {
  const started = Date.now();
  if (typeof slug !== 'string' || !SLUG.test(slug)) throw new BuildError('Invalid slug');
  if (!PRESETS.includes(preset)) throw new BuildError('Invalid preset');
  if (typeof base !== 'string' || !BASE.test(base)) throw new BuildError('Invalid base');
  if (!content || typeof content !== 'object' || typeof content.url !== 'string') {
    throw new BuildError('Invalid content');
  }
  // Discarded while it waited its turn: don't compile it.
  if (removedSince(removedDrafts, slug, asked)) {
    throw new BuildError('The draft was discarded while it was being built');
  }
  const { dist, work } = await compile(slug, preset, { ...content, draft: true }, base);
  const target = join(DRAFTS, slug);
  const discarded = async () => {
    if (!removedSince(removedDrafts, slug, asked)) return;
    await Promise.all(
      [target, `${target}.new`, work].map((path) => rm(path, { recursive: true, force: true })),
    );
    throw new BuildError('The draft was discarded while it was being built');
  };
  await discarded();
  await rm(`${target}.new`, { recursive: true, force: true });
  await mkdir(DRAFTS, { recursive: true });
  await cp(dist, `${target}.new`, { recursive: true });
  await rm(target, { recursive: true, force: true });
  await rename(`${target}.new`, target);
  await discarded();
  await rm(work, { recursive: true, force: true });
  return { ok: true, ms: Date.now() - started };
}

async function expired(dir) {
  const info = await stat(dir).catch(() => null);
  return info !== null && Date.now() - info.mtimeMs > DRAFT_KEEP_MS;
}

/** Deletes the draft previews past their time, also of sites nobody is editing. */
async function sweepDrafts() {
  for (const slug of await readdir(DRAFTS).catch(() => [])) {
    const dir = join(DRAFTS, slug);
    if (await expired(dir)) await rm(dir, { recursive: true, force: true });
  }
}

/** A file of a draft's preview: `null` when there is none. */
async function draftFile(slug, path) {
  if (!SLUG.test(slug)) return null;
  if (await expired(join(DRAFTS, slug))) {
    await rm(join(DRAFTS, slug), { recursive: true, force: true });
    return null;
  }
  const clean = decodeURIComponent(path).replace(/^\/+/, '') || 'index.html';
  if (clean.split('/').some((part) => part === '..' || part.startsWith('.'))) return null;
  const name = /\.[a-z0-9]+$/i.test(clean) ? clean : `${clean}.html`;
  const file = join(DRAFTS, slug, name);
  try {
    if (!(await stat(file)).isFile()) return null;
  } catch {
    return null;
  }
  const extension = name.split('.').pop().toLowerCase();
  return { file, type: TYPES[extension] ?? 'application/octet-stream' };
}

async function build({ slug, preset, domains, content }, asked) {
  const started = Date.now();
  if (typeof slug !== 'string' || !SLUG.test(slug)) throw new BuildError('Invalid slug');
  if (!PRESETS.includes(preset)) throw new BuildError('Invalid preset');
  if (!Array.isArray(domains) || domains.length === 0 || !domains.every((d) => DOMAIN.test(d))) {
    throw new BuildError('Invalid domains');
  }
  if (!content || typeof content !== 'object' || typeof content.url !== 'string') {
    throw new BuildError('Invalid content');
  }
  if (removedSince(removedSites, slug, asked)) throw new BuildError(SITE_REMOVED);

  const { dist, work } = await compile(slug, preset, content);
  if (removedSince(removedSites, slug, asked)) {
    await rm(work, { recursive: true, force: true });
    throw new BuildError(SITE_REMOVED);
  }

  // To the millisecond: two builds in one second would share a folder, and what the second one no
  // longer has would stay published.
  const release = new Date().toISOString().replace(/\D/g, '');
  const root = join(SITES, slug);
  await mkdir(join(root, 'releases'), { recursive: true });
  await rm(join(root, 'releases', release), { recursive: true, force: true });
  await cp(dist, join(root, 'releases', release), { recursive: true });
  // Swap `current` in one step: Nginx serves either the old release or the new one.
  await rm(join(root, 'current.new'), { force: true });
  await symlink(join('releases', release), join(root, 'current.new'));
  await rename(join(root, 'current.new'), join(root, 'current'));
  // A site that has shown menu photos keeps no old releases: a photo taken off on purpose (someone
  // in it asked) must not stay on disk.
  const photos = join(root, 'menu-photos');
  if (imagesOf(content).some((image) => MENU_PHOTO.test(image.file))) await writeFile(photos, '');
  const keep = (await stat(photos).catch(() => null)) ? 1 : KEEP_RELEASES;
  // The release just made is served: never a candidate, whatever the clock said.
  const older = (await readdir(join(root, 'releases'))).filter((name) => name !== release).sort();
  for (const old of older.slice(0, Math.max(0, older.length - (keep - 1)))) {
    await rm(join(root, 'releases', old), { recursive: true, force: true });
  }
  // Read by deploy/sites/sync-sites.sh on the host, which publishes the domains through Nginx.
  await writeFile(join(root, 'domains'), `${domains.join('\n')}\n`);
  // Built again: no longer on its way out. Unless it was removed while publishing: then the mark
  // is written (again), so the host takes down what was just written.
  await rm(join(root, 'remove'), { force: true });
  await rm(work, { recursive: true, force: true });
  if (removedSince(removedSites, slug, asked)) {
    await markForRemoval(root);
    throw new BuildError(SITE_REMOVED);
  }
  return { ok: true, release, ms: Date.now() - started };
}

/**
 * Marks a site for removal: the host's sync-sites.sh unpublishes its domains and deletes the
 * folder. Asked for request previews and for managed sites taken down.
 */
async function remove(slug) {
  if (!SLUG.test(slug)) throw new BuildError('Invalid slug');
  // Counted before anything else: a first build may not have made the folder yet.
  removedSites.set(slug, ++removalCount);
  const root = join(SITES, slug);
  try {
    await stat(root);
  } catch {
    return { ok: true, removed: false };
  }
  await markForRemoval(root);
  return { ok: true, removed: true };
}

async function presets() {
  const list = [];
  for (const key of PRESETS) {
    const url = pathToFileURL(join(TEMPLATE, 'examples', key, 'site.ts')).href;
    // The demos' news posts are not starting content.
    const { news: _news, ...content } = (await import(url)).default;
    list.push({ key, content });
  }
  return { presets: list };
}

function authorized(header) {
  if (!TOKEN) return false;
  const given = Buffer.from(header?.startsWith('Bearer ') ? header.slice(7) : '');
  const expected = Buffer.from(TOKEN);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

let queue = Promise.resolve();

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

const server = createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && req.url === '/health') return send(res, 200, { ok: true });
    if (!authorized(req.headers.authorization)) return send(res, 401, { ok: false, error: 'Unauthorized' });
    if (req.method === 'GET' && req.url === '/presets') return send(res, 200, await presets());
    if (req.method === 'POST' && (req.url === '/build' || req.url === '/drafts')) {
      // Read before the body: a removal that arrives from here on cancels this job.
      const asked = removalCount;
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 1_000_000) return send(res, 413, { ok: false, error: 'Too large' });
        chunks.push(chunk);
      }
      const input = JSON.parse(Buffer.concat(chunks).toString() || '{}');
      const job = queue.then(() =>
        req.url === '/build' ? build(input, asked) : buildDraft(input, asked),
      );
      queue = job.catch(() => undefined);
      try {
        return send(res, 200, await job);
      } catch (error) {
        if (error instanceof BuildError) return send(res, 422, { ok: false, error: error.message });
        throw error;
      }
    }
    const draft = /^\/drafts\/([^/?]+)(\/[^?]*)?/.exec(req.url ?? '');
    if (draft && req.method === 'GET') {
      const found = await draftFile(draft[1], draft[2] ?? '/');
      if (!found) return send(res, 404, { ok: false, error: 'Not found' });
      res.writeHead(200, { 'Content-Type': found.type });
      return createReadStream(found.file).pipe(res);
    }
    if (draft && req.method === 'DELETE' && !draft[2]) {
      if (!SLUG.test(draft[1])) return send(res, 422, { ok: false, error: 'Invalid slug' });
      removedDrafts.set(draft[1], ++removalCount);
      await rm(join(DRAFTS, draft[1]), { recursive: true, force: true });
      return send(res, 200, { ok: true });
    }
    const removal = req.method === 'DELETE' && /^\/sites\/([^/]+)$/.exec(req.url ?? '');
    if (removal) {
      try {
        return send(res, 200, await remove(decodeURIComponent(removal[1])));
      } catch (error) {
        if (error instanceof BuildError) return send(res, 422, { ok: false, error: error.message });
        throw error;
      }
    }
    return send(res, 404, { ok: false, error: 'Not found' });
  } catch (error) {
    console.error(error);
    return send(res, 500, { ok: false, error: 'Build failed' });
  }
});

server.listen(PORT, () => console.log(`site-builder listening on ${PORT}`));
void sweepDrafts();
setInterval(() => void sweepDrafts(), 60 * 60 * 1000).unref();
