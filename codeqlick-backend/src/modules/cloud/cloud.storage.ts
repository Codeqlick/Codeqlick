import { createHash, randomBytes } from 'node:crypto';
import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import type { ReadableStreamReadResult } from 'node:stream/web';
import { HttpException, HttpStatus, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { create, list, x } from 'tar';
import { AppConfigService } from '../../config/app-config.service.js';
import {
  RULES_MARKER,
  describeErrors,
  needsMarker,
  parseConfig,
  sizeError,
  type CloudConfig,
  type ConfigError,
  type ConfigLimits,
} from './cloud-config.js';
import { protects, type ProtectionMode } from './cloud-protection.js';
import {
  compareFiles,
  CONCURRENT_COMPARES,
  DeploymentHashes,
  isMissing,
  Limiter,
  listFiles,
  type DeploymentComparison,
  type DeploymentFile,
} from './cloud-deployment-files.js';

/** What unpacking a bundle may take (from the team's plan). */
export interface BundleLimits {
  bytes: number;
  files: number;
  /**
   * `codeqlick.json` (architecture 4.13): the text sent next to the bundle (it wins over the
   * bundle's own file) and the plan's limits. Without it the file is deleted but not read.
   */
  config?: { text?: string; limits: ConfigLimits; plan: string };
}

export interface Unpacked {
  sizeBytes: number;
  fileCount: number;
  /** The parsed rules, null when the deployment has none. */
  config: CloudConfig | null;
}

const CONFIG_FILE = 'codeqlick.json';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const ALLOWED_TYPES = new Set(['File', 'OldFile', 'ContiguousFile', 'Directory']);
const SEGMENT_MAX_BYTES = 255;
const PATH_MAX_BYTES = 1024;

/** A bundle refused, with the reason the developer reads (400, or 413 for its size). */
export class BundleError extends HttpException {
  /** Each problem of an invalid `codeqlick.json` (the problem body lists them). */
  readonly errors?: ConfigError[];

  constructor(
    message: string,
    status: HttpStatus = HttpStatus.BAD_REQUEST,
    errors?: ConfigError[],
  ) {
    super(errors ? { message, detail: message, errors } : message, status);
    this.errors = errors;
  }
}

/** An invalid `codeqlick.json`: the first problem is the message, all of them the `errors`. */
export function configProblem(errors: ConfigError[]): BundleError {
  return new BundleError(describeErrors(errors), HttpStatus.BAD_REQUEST, errors);
}

/**
 * A path inside a bundle, normalised (`./a/b/` → `a/b`), or an error when it could escape its
 * folder or isn't a plain name. Empty for the bundle's root itself.
 */
export function bundlePath(raw: string): string {
  let path = raw.replace(/^(?:\.\/)+/, '').replace(/\/+$/, '');
  if (path === '.' || path === '') return '';
  if (path.startsWith('/') || path.includes('\\')) throw new BundleError(`Bad path: ${raw}`);
  if (Buffer.byteLength(path) > PATH_MAX_BYTES) throw new BundleError(`Path too long: ${raw}`);
  path = path.replace(/\/{2,}/g, '/');
  for (const part of path.split('/')) {
    if (part === '.' || part === '..' || part === '') throw new BundleError(`Bad path: ${raw}`);
    if (Buffer.byteLength(part) > SEGMENT_MAX_BYTES) throw new BundleError(`Name too long: ${raw}`);
    // Printable characters only: no control characters or DEL.
    if ([...part].some((char) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f)) {
      throw new BundleError(`Bad character in: ${raw}`);
    }
  }
  return path;
}

/** Host labels: `<slug>` for production and `<slug>--<shortId>` for each deployment (and `<slug>--b-<branch>`, see `branchLabel`). */
export const productionLabel = (slug: string) => slug;

/** The domain projects are served from when `CLOUD_HOSTING_DOMAIN` isn't set. */
export const DEFAULT_CLOUD_DOMAIN = 'codeqlick.app';

/** A project's public address, `https://<slug>.<domain>`. */
export function projectAddress(slug: string, domain: string = DEFAULT_CLOUD_DOMAIN): string {
  return `https://${productionLabel(slug)}.${domain}`;
}
export const deploymentLabel = (slug: string, shortId: string) => `${slug}--${shortId}`;

/**
 * The fixed address of a branch's newest preview: `<slug>--b-<branch>`, the branch lowercased
 * with each run of other characters as one `-`. The label stays within DNS's 63 characters: a
 * longer (or empty) branch is cut and ends in `-` plus 6 hex digits of its SHA-256.
 */
export function branchLabel(slug: string, branch: string): string {
  const part = branch
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const budget = 63 - slug.length - 4;
  if (part !== '' && part.length <= budget) return `${slug}--b-${part}`;
  const hash = createHash('sha256').update(branch).digest('hex').slice(0, 6);
  const cut = part.slice(0, Math.max(budget - 7, 0)).replace(/-+$/, '');
  return `${slug}--b-${cut === '' ? hash : `${cut}-${hash}`}`;
}

/**
 * Codeqlick's files on disk (architecture 8.3): unpacked deployments, the host links Nginx
 * follows, and the custom domains `sync-sites.sh` publishes. The only code that touches them.
 */
@Injectable()
export class CloudStorage {
  /** Files' hashes of the last deployments compared (architecture 4.13, "Files and comparison"). */
  private readonly hashes = new DeploymentHashes();
  /** At most two comparisons stream files from disk at once. */
  private readonly compares = new Limiter(CONCURRENT_COMPARES);

  constructor(private readonly config: AppConfigService) {}

  /** The hosting domain and root, or 503 while hosting isn't set up. */
  hosting(): { domain: string; root: string } {
    const hosting = this.config.cloudHosting;
    if (!hosting) throw new ServiceUnavailableException('Hosting is not set up yet');
    return hosting;
  }

  get available(): boolean {
    return this.config.cloudHosting !== undefined;
  }

  private dir(...parts: string[]): string {
    return join(this.hosting().root, ...parts);
  }

  private async ensureFolders(): Promise<void> {
    for (const folder of ['deployments', 'hosts', 'domains', 'pages']) {
      await mkdir(this.dir(folder), { recursive: true, mode: 0o755 });
    }
  }

  /**
   * Checks a `tar.gz` bundle and unpacks it as deployment `id`. Only regular files and folders,
   * paths that stay inside, within the limits and with an `index.html` at the root; anything
   * else throws a BundleError and leaves nothing behind.
   */
  async unpack(bundle: string, id: string, limits: BundleLimits): Promise<Unpacked> {
    // The sent `config` is checked first: a refused file costs no unpacking.
    let sent: { config: CloudConfig | null } | undefined;
    if (limits.config?.text?.trim()) {
      const parsed = parseConfig(limits.config.text, limits.config.limits, limits.config.plan);
      if (!parsed.ok) throw configProblem(parsed.errors);
      sent = { config: parsed.config };
    }
    await this.ensureFolders();
    let declared = 0;
    let files = 0;
    let problem: BundleError | undefined;
    try {
      await list({
        file: bundle,
        strict: true,
        onEntry: (entry) => {
          if (problem) return;
          try {
            if (!ALLOWED_TYPES.has(entry.type)) {
              throw new BundleError(
                `Only files and folders are allowed (${entry.path} is a ${entry.type})`,
              );
            }
            const path = bundlePath(entry.path);
            if (path.split('/').some((part) => part.startsWith('.cq-'))) {
              throw new BundleError(
                `Names starting with .cq- are reserved for Codeqlick (${entry.path})`,
              );
            }
            if (entry.type !== 'Directory') {
              files += 1;
              declared += entry.size;
            }
            if (files > limits.files) {
              throw new BundleError(
                `More than ${limits.files} files`,
                HttpStatus.PAYLOAD_TOO_LARGE,
              );
            }
            if (declared > limits.bytes) {
              throw new BundleError(
                `More than ${Math.round(limits.bytes / 1024 / 1024)} MB unpacked`,
                HttpStatus.PAYLOAD_TOO_LARGE,
              );
            }
          } catch (error) {
            problem = error instanceof BundleError ? error : new BundleError('Unreadable bundle');
          }
        },
      });
    } catch {
      throw new BundleError('The bundle is not a valid tar.gz');
    }
    if (problem) throw problem;
    if (files === 0) throw new BundleError('The bundle is empty');

    const target = this.dir('deployments', id);
    const work = `${target}.tmp`;
    await rm(work, { recursive: true, force: true });
    await mkdir(work, { recursive: true, mode: 0o755 });
    try {
      await x({
        file: bundle,
        cwd: work,
        strict: true,
        preservePaths: false,
        preserveOwner: false,
        noMtime: true,
        filter: (_path, entry) => ALLOWED_TYPES.has(entry.type),
      });
      const config = await this.readConfig(work, limits.config, sent);
      const result = await this.normalise(work);
      try {
        const index = await lstat(join(work, 'index.html'));
        if (!index.isFile()) throw new Error('not a file');
      } catch {
        throw new BundleError('There is no index.html at the root of the folder');
      }
      if (result.sizeBytes > limits.bytes || result.fileCount > limits.files) {
        throw new BundleError('The bundle is larger than declared', HttpStatus.PAYLOAD_TOO_LARGE);
      }
      // Only the API writes the marker, so an upload can't fake it (it is never in the bundle).
      if (needsMarker(config)) await writeFile(join(work, RULES_MARKER), '', { mode: 0o644 });
      await rename(work, target);
      return { ...result, config };
    } catch (error) {
      await rm(work, { recursive: true, force: true });
      if (error instanceof BundleError) throw error;
      throw new BundleError('The bundle could not be unpacked');
    }
  }

  /**
   * Takes `codeqlick.json` out of an unpacked bundle (it is never served: neither the link keys
   * nor the rules are public) and checks it, the sent text first, the bundle's own otherwise.
   */
  private async readConfig(
    work: string,
    options: BundleLimits['config'],
    sent: { config: CloudConfig | null } | undefined,
  ): Promise<CloudConfig | null> {
    const file = join(work, CONFIG_FILE);
    try {
      if (sent) return sent.config;
      let source: string | undefined;
      if (options) {
        const info = await lstat(file).catch(() => null);
        if (info?.isFile()) {
          if (info.size > options.limits.bytes) {
            throw configProblem([sizeError(info.size, options.limits, options.plan)]);
          }
          source = await readFile(file, 'utf8');
        }
      }
      if (source === undefined || !options) return null;
      const parsed = parseConfig(source, options.limits, options.plan);
      if (!parsed.ok) throw configProblem(parsed.errors);
      return parsed.config;
    } finally {
      await rm(file, { recursive: true, force: true });
    }
  }

  /** Walks an unpacked tree: folders 755, files 644, anything else refused; sums sizes. */
  private async normalise(root: string): Promise<Omit<Unpacked, 'config'>> {
    let sizeBytes = 0;
    let fileCount = 0;
    const walk = async (folder: string): Promise<void> => {
      await chmod(folder, 0o755);
      for (const entry of await readdir(folder, { withFileTypes: true })) {
        const path = join(folder, entry.name);
        if (entry.isDirectory()) {
          await walk(path);
        } else if (entry.isFile()) {
          await chmod(path, 0o644);
          sizeBytes += (await lstat(path)).size;
          fileCount += 1;
        } else {
          throw new BundleError('Only files and folders are allowed');
        }
      }
    };
    await walk(root);
    return { sizeBytes, fileCount };
  }

  /**
   * A deployment's folder packed as a `tar.gz` stream, built while it is read (decision 60): its
   * entries by name, so paths are the uploaded ones without `./` (except names starting with `@`,
   * which tar would read as archives to append), dotfiles included, links never followed.
   * Resolves once the first bytes are ready, so an early failure is an ordinary error; null when
   * the folder is gone. If a file disappears later (the hourly cleanup), the stream fails with
   * that error instead of ending as an incomplete archive.
   */
  async archive(id: string): Promise<Readable | null> {
    const folder = this.dir('deployments', id);
    let names: string[];
    try {
      names = (await readdir(folder)).sort();
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
    if (names.length === 0) return null;
    const entries = names.map((name) => (name.startsWith('@') ? `./${name}` : name));
    const stream = create(
      { gzip: true, portable: true, strict: true, follow: false, cwd: resolve(folder) },
      entries,
    );
    const reader = stream.getReader();
    let first: ReadableStreamReadResult<Uint8Array>;
    try {
      first = await reader.read();
    } catch (error) {
      await reader.cancel().catch(() => undefined);
      if (isMissing(error)) return null;
      throw error;
    }
    if (first.done) return null;
    const out = new Readable({
      read() {
        reader.read().then(
          (chunk) => {
            // Cancelling (the reader went away) settles a pending read as done: that is not the
            // end of a complete archive, so a destroyed stream never ends.
            if (this.destroyed) return;
            if (chunk.done) this.push(null);
            else this.push(chunk.value);
          },
          // A later failure fails the reader's stream, it doesn't end it as a short archive.
          (error: unknown) => {
            if (!this.destroyed) this.destroy(error as Error);
          },
        );
      },
      destroy(error, callback) {
        // The reader went away (or packing failed): cancelling stops the packer, which closes
        // the files it has open.
        reader.cancel().then(
          () => callback(error),
          () => callback(error),
        );
      },
    });
    out.push(first.value);
    // A failure before Nest pipes the stream (while the event is recorded) must not crash the
    // process; Nest's own handler takes over once it pipes, and the connection is cut.
    out.on('error', () => undefined);
    return out;
  }

  /** Points `hosts/<label>` at a deployment, atomically (a new link renamed over the old). */
  async link(label: string, deploymentId: string): Promise<void> {
    await this.replaceLink(label, join('..', 'deployments', deploymentId));
  }

  /** Points `hosts/<label>` at the "suspended" page. */
  async linkSuspended(label: string): Promise<void> {
    await this.replaceLink(label, join('..', 'pages', 'suspended'));
  }

  private async replaceLink(label: string, target: string): Promise<void> {
    await this.ensureFolders();
    const temporary = this.dir('hosts', `.${label}.${randomBytes(6).toString('hex')}`);
    await symlink(target, temporary);
    try {
      await rename(temporary, this.dir('hosts', label));
    } catch (error) {
      await unlink(temporary).catch(() => undefined);
      throw error;
    }
  }

  async unlinkHost(label: string): Promise<void> {
    if (!this.available) return;
    await rm(this.dir('hosts', label), { force: true });
  }

  async removeDeployment(id: string): Promise<void> {
    this.hashes.forget(id);
    if (!this.available) return;
    await rm(this.dir('deployments', id), { recursive: true, force: true });
  }

  /**
   * Is `path` (such as `/about.html`) a regular file of deployment `id`? The edge check's own
   * read-only look at the files; never leaves the deployment's folder.
   */
  async isFile(id: string, path: string): Promise<boolean> {
    if (!this.available || !UUID.test(id) || !path.startsWith('/') || path.includes('\0')) {
      return false;
    }
    const root = resolve(this.dir('deployments', id));
    const full = resolve(root, `.${path}`);
    if (!full.startsWith(root + sep)) return false;
    return stat(full).then(
      (info) => info.isFile(),
      () => false,
    );
  }

  /** Writes the `.cq-rules` marker of the deployments whose rules need it and lack it (hourly). */
  async reconcileRules(
    deployments: Array<{ id: string; config: CloudConfig | null }>,
  ): Promise<void> {
    if (!this.available) return;
    for (const deployment of deployments) {
      if (!needsMarker(deployment.config)) continue;
      const folder = this.dir('deployments', deployment.id);
      const exists = await lstat(folder).then(
        (info) => info.isDirectory(),
        () => false,
      );
      if (!exists) continue;
      const marker = join(folder, RULES_MARKER);
      const marked = await lstat(marker).then(
        () => true,
        () => false,
      );
      if (!marked) await writeFile(marker, '', { mode: 0o644 });
    }
  }

  /**
   * A deployment's files (relative path and size, sorted by path); symbolic links are skipped and
   * never followed. `null` when its folder is gone.
   */
  async deploymentFiles(id: string): Promise<DeploymentFile[] | null> {
    return await listFiles(this.dir('deployments', id));
  }

  /**
   * Compares deployment `id` with `withId` (added, removed, changed, unchanged), hashing only files
   * of equal size and keeping those hashes in memory. `null` when either folder is gone.
   */
  async compareDeployments(id: string, withId: string): Promise<DeploymentComparison | null> {
    const root = this.dir('deployments', id);
    const withRoot = this.dir('deployments', withId);
    return this.compares.run(async () => {
      const [files, withFiles] = await Promise.all([listFiles(root), listFiles(withRoot)]);
      if (!files || !withFiles) return null;
      try {
        return await compareFiles(
          { id, root, files },
          { id: withId, root: withRoot, files: withFiles },
          this.hashes,
        );
      } catch (error) {
        // Deleted while it was being read (the hourly cleanup): as if its files were gone.
        if (isMissing(error)) return null;
        throw error;
      }
    });
  }

  /** Asks the host to publish a verified custom domain for the project (`sync-sites.sh`). */
  async writeDomain(domain: string, slug: string): Promise<void> {
    await this.ensureFolders();
    await writeFile(this.dir('domains', domain), `${slug}\n`, { mode: 0o644 });
  }

  async removeDomain(domain: string): Promise<void> {
    if (!this.available) return;
    await rm(this.dir('domains', domain), { force: true });
  }

  // ── Password protection's markers (architecture 4.13, decision 50) ────────────────────────

  /** The marker files a mode needs: `<slug>.previews` and, for `ALL`, `<slug>.production`. */
  private markers(slug: string, mode: ProtectionMode): Array<{ name: string; wanted: boolean }> {
    return [
      { name: `${slug}.previews`, wanted: protects(mode, 'previews') },
      { name: `${slug}.production`, wanted: protects(mode, 'production') },
    ];
  }

  /** Writes or removes the project's markers for its mode; nothing while hosting isn't set up. */
  async writeProtection(slug: string, mode: ProtectionMode): Promise<void> {
    if (!this.available) return;
    await mkdir(this.dir('protect'), { recursive: true, mode: 0o755 });
    for (const marker of this.markers(slug, mode)) {
      const path = this.dir('protect', marker.name);
      if (marker.wanted) await writeFile(path, '', { mode: 0o644 });
      else await rm(path, { force: true });
    }
  }

  async removeProtection(slug: string): Promise<void> {
    await this.writeProtection(slug, 'OFF');
  }

  /**
   * Puts the markers right against the database: the protected projects' are written, any other
   * marker is removed (hourly and at start), unless it was written after `readAt`, when the
   * projects were read.
   */
  async reconcileProtection(
    projects: Array<{ slug: string; protection: ProtectionMode }>,
    readAt: Date,
  ): Promise<void> {
    if (!this.available) return;
    await mkdir(this.dir('protect'), { recursive: true, mode: 0o755 });
    const wanted = new Set<string>();
    for (const project of projects) {
      for (const marker of this.markers(project.slug, project.protection)) {
        if (marker.wanted) wanted.add(marker.name);
      }
    }
    for (const name of await readdir(this.dir('protect'))) {
      if (!name.endsWith('.previews') && !name.endsWith('.production')) continue;
      if (wanted.has(name)) continue;
      // A marker written since the database was read belongs to a change this read didn't see:
      // it stays until the next check (2 s of slack for coarse file times).
      const path = this.dir('protect', name);
      const written = await lstat(path).then(
        (stat) => stat.mtimeMs,
        () => null,
      );
      if (written === null || written > readAt.getTime() - 2000) continue;
      await rm(path, { force: true });
    }
    for (const name of wanted) await writeFile(this.dir('protect', name), '', { mode: 0o644 });
  }
}
