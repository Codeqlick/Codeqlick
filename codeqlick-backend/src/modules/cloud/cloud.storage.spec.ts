import { randomBytes } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { gzipSync } from 'node:zlib';
import { list } from 'tar';
import { describe, expect, it } from 'vitest';
import type { AppConfigService } from '../../config/app-config.service.js';
import {
  branchLabel,
  BundleError,
  bundlePath,
  CloudStorage,
  deploymentLabel,
  productionLabel,
} from './cloud.storage.js';

describe('bundlePath', () => {
  it('normalises plain paths', () => {
    expect(bundlePath('./')).toBe('');
    expect(bundlePath('./index.html')).toBe('index.html');
    expect(bundlePath('assets/app.js')).toBe('assets/app.js');
    expect(bundlePath('./docs/guide/')).toBe('docs/guide');
    expect(bundlePath('.well-known/security.txt')).toBe('.well-known/security.txt');
  });

  it('refuses paths that could leave the folder', () => {
    for (const path of ['../etc/passwd', 'a/../../b', '/etc/passwd', 'a/./b', 'a\\b']) {
      expect(() => bundlePath(path)).toThrow(BundleError);
    }
  });

  it('refuses control characters and overlong names', () => {
    expect(() => bundlePath('a\nb')).toThrow(BundleError);
    expect(() => bundlePath(`${'x'.repeat(256)}.html`)).toThrow(BundleError);
    expect(() => bundlePath(`${'abcd/'.repeat(250)}x`)).toThrow(BundleError);
  });
});

describe('host labels', () => {
  it('names production and each deployment', () => {
    expect(productionLabel('docs')).toBe('docs');
    expect(deploymentLabel('docs', 'a1b2c3d4')).toBe('docs--a1b2c3d4');
  });
});

describe('CloudStorage.archive', () => {
  it('packs a deployment folder with its uploaded paths, dotfiles and @ names included', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cq-archive-'));
    try {
      const folder = join(root, 'deployments', 'd1');
      await mkdir(join(folder, 'assets'), { recursive: true });
      await writeFile(join(folder, 'index.html'), '<h1>hi</h1>');
      await writeFile(join(folder, '.nojekyll'), '');
      await writeFile(join(folder, 'assets', 'app.js'), 'console.log(1)');
      // Without a `./`, tar would read these as archives to append.
      await mkdir(join(folder, '@scope'));
      await writeFile(join(folder, '@scope', 'a.js'), 'a');
      await writeFile(join(folder, '@vite.js'), 'v');
      const storage = new CloudStorage({
        cloudHosting: { domain: 'cloud.test', root },
      } as unknown as AppConfigService);

      const stream = await storage.archive('d1');
      const file = join(root, 'out.tar.gz');
      await pipeline(stream!, createWriteStream(file));
      const paths: string[] = [];
      await list({ file, onEntry: (entry) => paths.push(entry.path) });

      expect(paths.sort()).toEqual([
        './@scope/',
        './@scope/a.js',
        './@vite.js',
        '.nojekyll',
        'assets/',
        'assets/app.js',
        'index.html',
      ]);
      expect(await storage.archive('gone')).toBeNull();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('branchLabel', () => {
  const shape = /^[a-z0-9]+(?:-[a-z0-9]+)*--b-[a-z0-9]+(?:-[a-z0-9]+)*$/;

  it('names a short branch', () => {
    expect(branchLabel('docs', 'dev')).toBe('docs--b-dev');
  });

  it('lowercases and turns each run of other characters into one dash', () => {
    expect(branchLabel('docs', 'feature/Foo_Bar')).toBe('docs--b-feature-foo-bar');
    expect(branchLabel('docs', '--fix//a..b--')).toBe('docs--b-fix-a-b');
  });

  it('keeps a branch that fills the budget exactly', () => {
    const slug = 'a'.repeat(40);
    const part = 'b'.repeat(63 - 40 - 4);
    expect(branchLabel(slug, part)).toBe(`${slug}--b-${part}`);
  });

  it('cuts a long branch and ends with a hash of it', () => {
    const slug = 'a'.repeat(40);
    const branch = 'feature/' + 'x'.repeat(60);
    const label = branchLabel(slug, branch);
    expect(label).toHaveLength(63);
    expect(label.startsWith(`${slug}--b-feature-xxxx`)).toBe(true);
    expect(label).toMatch(/-[0-9a-f]{6}$/);
    expect(label).toMatch(shape);
    // Two long branches that start alike stay apart.
    expect(branchLabel(slug, `${branch}1`)).not.toBe(label);
  });

  it('drops a trailing dash left by the cut', () => {
    const slug = 'a'.repeat(40); // budget 19, cut at 12
    const label = branchLabel(slug, 'abcdefghijk-lmnopqrstuvwxyz');
    expect(label).toMatch(/^a+--b-abcdefghijk-[0-9a-f]{6}$/);
  });

  it('uses the hash alone when nothing is left after sanitising', () => {
    const label = branchLabel('docs', '___');
    expect(label).toMatch(/^docs--b-[0-9a-f]{6}$/);
    expect(label).toMatch(shape);
    expect(branchLabel('docs', '///')).not.toBe(label);
  });

  it('always yields a valid label of at most 63 characters', () => {
    const slugs = ['abc', 'my-site', 'a'.repeat(40)];
    const branches = [
      'main',
      'x',
      '___',
      'Feature/ÑANDÚ',
      'a'.repeat(200),
      '-',
      'release/1.2.3',
      '日本語',
    ];
    for (const slug of slugs) {
      for (const branch of branches) {
        const label = branchLabel(slug, branch);
        expect(label).toMatch(shape);
        expect(label.length).toBeLessThanOrEqual(63);
        expect(label.startsWith(`${slug}--b-`)).toBe(true);
      }
    }
  });
});

/** One 512-byte ustar header, built by hand so a test can send what no tar tool would write. */
function header(name: string, type: string, size = 0, linkname = ''): Buffer {
  const block = Buffer.alloc(512);
  block.write(name, 0, 100, 'utf8');
  block.write('0000644\0', 100, 'ascii');
  block.write('0000000\0', 108, 'ascii');
  block.write('0000000\0', 116, 'ascii');
  block.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 'ascii');
  block.write('00000000000\0', 136, 'ascii');
  block.write('        ', 148, 'ascii');
  block.write(type, 156, 'ascii');
  block.write(linkname, 157, 100, 'utf8');
  block.write('ustar\0', 257, 'ascii');
  block.write('00', 263, 'ascii');
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii');
  return block;
}

function body(content: string | Buffer): Buffer {
  const data = Buffer.from(content);
  return Buffer.concat([data, Buffer.alloc((512 - (data.length % 512)) % 512)]);
}

const file = (name: string, content = 'x') => [
  header(name, '0', Buffer.byteLength(content)),
  body(content),
];

/** A PAX extended header: each record is `<length> <key>=<value>\n`, the length counting itself. */
function pax(key: string, value: string): Buffer[] {
  const rest = ` ${key}=${value}\n`;
  let length = rest.length + 1;
  while (`${length}${rest}`.length !== length) length += 1;
  const record = `${length}${rest}`;
  return [header('PaxHeader', 'x', record.length), body(record)];
}

const gnuLongName = (name: string) => [
  header('././@LongLink', 'L', name.length + 1),
  body(`${name}\0`),
];

const tgz = (...blocks: Buffer[][]) =>
  gzipSync(Buffer.concat([...blocks.flat(), Buffer.alloc(1024)]));

describe('CloudStorage.unpack', () => {
  const limits = { bytes: 10 * 1024 * 1024, files: 100 };

  async function unpack(bundle: Buffer) {
    const root = await mkdtemp(join(tmpdir(), 'cq-unpack-'));
    const storage = new CloudStorage({
      cloudHosting: { domain: 'cloud.test', root },
    } as unknown as AppConfigService);
    const path = join(root, 'bundle.tar.gz');
    await writeFile(path, bundle);
    try {
      const result = await storage.unpack(path, 'd1', limits).then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      );
      const kept = await access(join(root, 'deployments', 'd1')).then(
        () => true,
        () => false,
      );
      const leftover = await access(join(root, 'deployments', 'd1.tmp')).then(
        () => true,
        () => false,
      );
      return { ...result, kept, leftover, root };
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }

  it('unpacks a plain bundle', async () => {
    const result = await unpack(tgz([header('assets/', '5')], file('index.html', '<h1>hi</h1>')));
    expect('error' in result ? result.error : undefined).toBeUndefined();
    expect(result.kept).toBe(true);
  });

  const refused: [string, Buffer, RegExp][] = [
    [
      'a hard link',
      tgz(file('index.html'), [header('copy.html', '1', 0, 'index.html')]),
      /is a Link/,
    ],
    [
      'a hard link out of the folder',
      tgz(file('index.html'), [header('p', '1', 0, '/etc/passwd')]),
      /is a Link/,
    ],
    [
      'a symbolic link',
      tgz(file('index.html'), [header('l', '2', 0, '/etc/passwd')]),
      /is a SymbolicLink/,
    ],
    ['a character device', tgz(file('index.html'), [header('dev', '3')]), /is a CharacterDevice/],
    ['a FIFO', tgz(file('index.html'), [header('fifo', '6')]), /is a FIFO/],
    ['a parent path', tgz(file('index.html'), file('../escape.html')), /Bad path/],
    ['an absolute path', tgz(file('index.html'), file('/tmp/escape.html')), /Bad path/],
    [
      'a parent path in a PAX header',
      tgz(file('index.html'), pax('path', '../escape.html'), file('safe.html')),
      /Bad path/,
    ],
    [
      'a parent path in a GNU long name',
      tgz(file('index.html'), gnuLongName('../escape.html'), file('safe.html')),
      /Bad path/,
    ],
    [
      'a GNU sparse file',
      tgz(file('index.html'), [header('sparse.html', 'S', 1), body('x')]),
      /is a SparseFile/,
    ],
    ['a reserved name', tgz(file('index.html'), file('a/.cq-rules')), /reserved/],
    [
      'a truncated archive',
      gzipSync(Buffer.concat([header('index.html', '0', 4096), body('x')])),
      /not a valid tar.gz/,
    ],
    [
      'a broken checksum',
      gzipSync(Buffer.concat([...file('index.html'), Buffer.alloc(512, 1), Buffer.alloc(1024)])),
      /not a valid tar.gz/,
    ],
  ];

  it.each(refused)('refuses %s and leaves nothing behind', async (_name, bundle, reason) => {
    const result = await unpack(bundle);
    expect('error' in result ? result.error : undefined).toBeInstanceOf(BundleError);
    expect((result as { error: Error }).error.message).toMatch(reason);
    expect(result.kept).toBe(false);
    expect(result.leftover).toBe(false);
  });
});

describe('CloudStorage.archive failures', () => {
  async function bigDeployment() {
    const root = await mkdtemp(join(tmpdir(), 'cq-archive-'));
    const folder = join(root, 'deployments', 'd1');
    await mkdir(folder, { recursive: true });
    // Incompressible files, enough that the first chunk comes long before the last file is read.
    for (let i = 0; i < 200; i += 1) {
      await writeFile(join(folder, `f${String(i).padStart(3, '0')}.bin`), randomBytes(16 * 1024));
    }
    const storage = new CloudStorage({
      cloudHosting: { domain: 'cloud.test', root },
    } as unknown as AppConfigService);
    return { root, folder, storage };
  }

  it('fails the stream, never ends it, when files go away after the first bytes', async () => {
    const { root, folder, storage } = await bigDeployment();
    try {
      const stream = (await storage.archive('d1'))!;
      await rm(folder, { recursive: true, force: true });
      let ended = false;
      stream.on('end', () => (ended = true));
      const outcome = await new Promise<string>((resolve) => {
        stream.on('error', () => resolve('error'));
        stream.on('end', () => resolve('end'));
        stream.resume();
      });
      expect(outcome).toBe('error');
      expect(ended).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('closes without ending when the reader goes away', async () => {
    const { root, storage } = await bigDeployment();
    try {
      const stream = (await storage.archive('d1'))!;
      let ended = false;
      stream.on('end', () => (ended = true));
      stream.once('data', () => stream.destroy());
      await new Promise<void>((resolve) => {
        stream.on('close', () => resolve());
        stream.resume();
      });
      // Give a pending read time to settle after the cancel.
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(ended).toBe(false);
      expect(stream.destroyed).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
