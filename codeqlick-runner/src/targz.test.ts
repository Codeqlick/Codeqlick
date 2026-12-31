import assert from 'node:assert/strict';
import { lstat, mkdir, mkdtemp, readFile, readdir, readlink, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { gzipSync } from 'node:zlib';
import { ArchiveRefused, unpackTarGz, type UnpackLimits } from './targz.ts';
import {
  chunked,
  dir,
  END,
  entry,
  file,
  gnuLong,
  gz,
  hardlink,
  pax,
  paxRaw,
  symlinkEntry,
  tar,
} from './testing/tar-writer.ts';

let root = '';
let canSymlink = true;

before(async () => {
  root = await mkdtemp(join(tmpdir(), 'cq-targz-'));
  try {
    await symlink('x', join(root, 'probe'));
  } catch {
    canSymlink = false;
  }
});
after(async () => {
  await rm(root, { recursive: true, force: true });
});

interface Result {
  dest: string;
  error: unknown;
  value?: { entries: number; bytes: number };
}

/** Unpacks into a fresh folder that has a sentinel sibling, and checks nothing leaked out of it. */
async function run(
  archive: Buffer,
  limits: Partial<UnpackLimits> = {},
  options: { raw?: boolean } = {},
): Promise<Result> {
  const base = await mkdtemp(join(root, 'case-'));
  const dest = join(base, 'dest');
  const sentinel = join(base, 'sentinel');
  await mkdir(dest);
  await mkdir(sentinel);
  const result: Result = { dest, error: undefined };
  try {
    result.value = await unpackTarGz(chunked(options.raw ? archive : gz(archive)), dest, limits);
  } catch (error) {
    result.error = error;
  }
  assert.deepEqual(await readdir(sentinel), [], 'the sentinel folder was touched');
  assert.deepEqual((await readdir(base)).sort(), ['dest', 'sentinel'], 'something left dest');
  return result;
}

async function refused(
  archive: Buffer,
  reason: RegExp,
  limits: Partial<UnpackLimits> = {},
  options: { raw?: boolean } = {},
): Promise<void> {
  const result = await run(archive, limits, options);
  assert.ok(result.error instanceof ArchiveRefused, `not refused: ${String(result.error)}`);
  assert.match(result.error.reason, reason);
}

async function accepted(archive: Buffer, limits: Partial<UnpackLimits> = {}): Promise<Result> {
  const result = await run(archive, limits);
  assert.equal(result.error, undefined, `refused: ${String(result.error)}`);
  return result;
}

describe('a good archive', () => {
  it('unpacks folders, files, modes and an inner link', async (t) => {
    const archive = tar([
      dir('./'),
      dir('src/'),
      file('src/index.js', 'console.log(1)\n', 0o664),
      file('bin/run.sh', '#!/bin/sh\n', 0o4755),
      file('deep/er/still/file.txt', 'x'),
      dir('empty/'),
      symlinkEntry('src/link', '../deep/er/still/file.txt'),
    ]);
    const { dest, value } = await accepted(archive);
    assert.equal(await readFile(join(dest, 'src/index.js'), 'utf8'), 'console.log(1)\n');
    assert.equal(await readFile(join(dest, 'deep/er/still/file.txt'), 'utf8'), 'x');
    assert.ok(value && value.bytes >= archive.length - 1024);
    if (process.platform !== 'win32') {
      assert.equal((await lstat(join(dest, 'src/index.js'))).mode & 0o7777, 0o644);
      assert.equal((await lstat(join(dest, 'bin/run.sh'))).mode & 0o7777, 0o755);
      assert.equal((await lstat(join(dest, 'src'))).mode & 0o7777, 0o755);
      assert.equal((await lstat(join(dest, 'deep/er'))).mode & 0o7777, 0o755);
    }
    if (canSymlink) {
      assert.equal(
        (await readlink(join(dest, 'src/link'))).replaceAll('\\', '/'),
        '../deep/er/still/file.txt',
      );
    } else t.diagnostic('symlink() is not allowed here: the link was not checked');
  });

  it('honours pax and GNU long names, the ustar prefix and ignores other pax keys', async () => {
    const long = `${'a'.repeat(120)}/${'b'.repeat(120)}/file.txt`;
    const archive = tar([
      pax({ path: long, mtime: '1.5', uid: '1000', 'SCHILY.xattr.user.x': 'y' }),
      file('short', 'pax'),
      gnuLong('L', 'gnu/long/name.txt'),
      file('ignored', 'gnu'),
      entry({ name: 'file.txt', prefix: 'pre/fix' }, 'prefix'),
      entry({ name: 'file.txt', prefix: 'ignored', magic: 'gnu' }, 'no prefix in gnu'),
      pax({}, 'g'),
    ]);
    const { dest } = await accepted(archive);
    assert.equal(await readFile(join(dest, ...long.split('/')), 'utf8'), 'pax');
    assert.equal(await readFile(join(dest, 'gnu/long/name.txt'), 'utf8'), 'gnu');
    assert.equal(await readFile(join(dest, 'pre/fix/file.txt'), 'utf8'), 'prefix');
    assert.equal(await readFile(join(dest, 'file.txt'), 'utf8'), 'no prefix in gnu');
  });

  it('accepts a folder entry after a file made its parent, once', async () => {
    await accepted(tar([file('a/b', 'x'), dir('a/')]));
    await refused(tar([file('a/b', 'x'), dir('a/'), dir('a/')]), /repeated/);
  });

  it('reads base-256 sizes and chunks of any size', async () => {
    const sizeField = Buffer.alloc(12);
    sizeField[0] = 0x80;
    sizeField[11] = 5;
    const archive = tar([entry({ name: 'f', sizeField }, 'hello')]);
    const base = await mkdtemp(join(root, 'chunks-'));
    for (const size of [1, 7, 511, 513]) {
      const dest = join(base, String(size));
      await mkdir(dest);
      await unpackTarGz(chunked(gz(archive), size), dest);
      assert.equal(await readFile(join(dest, 'f'), 'utf8'), 'hello');
    }
  });
});

describe('names', () => {
  it('refuses absolute names', async () => {
    await refused(tar([file('/etc/passwd', 'x')]), /absolute/);
    await refused(tar([pax({ path: '/abs' }), file('x')]), /absolute/);
  });
  it('refuses .. and other odd segments', async () => {
    await refused(tar([file('../x', 'x')]), /"\.\."/);
    await refused(tar([file('a/../x', 'x')]), /"\.\."/);
    await refused(tar([file('a/b/..', 'x')]), /"\.\."/);
    await refused(tar([file('a//b', 'x')]), /empty/);
    await refused(tar([file('a/./b', 'x')]), /"\."/);
    await refused(tar([file('././a', 'x')]), /"\."/);
    await refused(tar([dir('a//')]), /empty/);
  });
  it('refuses a NUL in a name from pax or GNU headers', async () => {
    await refused(tar([pax({ path: 'a\0b' }), file('x')]), /NUL/);
  });
  it('refuses a file with a trailing slash and names that are not UTF-8', async () => {
    await refused(tar([file('a/', 'x')]), /ends with a slash/);
    await refused(tar([entry({ name: Buffer.from([0x61, 0xff, 0xfe]) }, 'x')]), /UTF-8/);
  });
  it('accepts the root folder once only', async () => {
    await accepted(tar([dir('./'), file('a', 'x')]));
    await refused(tar([dir('./'), dir('./')]), /root folder appears twice/);
  });
  it('refuses a path of 1025 characters, accepts 1024', async () => {
    const ok = `${'d/'.repeat(511)}ab`;
    assert.equal(ok.length, 1024);
    await accepted(tar([pax({ path: ok }), file('x', 'x')]));
    await refused(tar([pax({ path: `${ok}c` }), file('x', 'x')]), /longer than 1024/);
  });
  it('refuses repeated paths, files and folders alike', async () => {
    await refused(tar([file('a', '1'), file('a', '2')]), /repeated/);
    await refused(tar([dir('d/'), dir('d/')]), /repeated/);
    await refused(tar([file('a', '1'), dir('a/')]), /repeated/);
    await refused(tar([dir('a/'), file('a', '1')]), /repeated/);
    await refused(tar([file('a', '1'), symlinkEntry('a', 'b')]), /repeated/);
  });
  it('refuses an entry whose parent is a file', async () => {
    await refused(tar([file('a', '1'), file('a/b', '2')]), /parent .* is a file/);
  });
  it('counts total name bytes', async () => {
    await refused(
      tar([file('a'.repeat(50), 'x'), file('b'.repeat(50), 'x')]),
      /names are too large/,
      {
        maxNameBytesTotal: 80,
      },
    );
  });
});

describe('types', () => {
  it('refuses hard links, devices, fifos and unknown types', async () => {
    await refused(tar([file('a', 'x'), hardlink('b', 'a')]), /hard link/);
    await refused(tar([entry({ name: 'dev', type: '3' })]), /unsupported type/);
    await refused(tar([entry({ name: 'dev', type: '4' })]), /unsupported type/);
    await refused(tar([entry({ name: 'fifo', type: '6' })]), /unsupported type/);
    await refused(tar([entry({ name: 'x', type: 'S' })]), /unsupported type/);
    await refused(tar([entry({ name: 'x', type: '7' }, 'x')]), /unsupported type/);
  });
  it('refuses data on a folder or link', async () => {
    await refused(
      tar([entry({ name: 'd', type: '5', size: 512 }, Buffer.alloc(512))]),
      /with data/,
    );
  });
  it('refuses bad checksums, bad numbers and negative sizes', async () => {
    await refused(tar([entry({ name: 'a', badChecksum: true }, 'x')]), /checksum/);
    await refused(
      tar([entry({ name: 'a', sizeField: Buffer.from('99999999999\0') }, 'x')]),
      /number/,
    );
    const negative = Buffer.alloc(12, 0xff);
    await refused(tar([entry({ name: 'a', sizeField: negative }, 'x')]), /negative/);
  });
  it('refuses setuid in the sense that it never keeps it', async () => {
    const { dest } = await accepted(tar([file('s', 'x', 0o6755)]));
    if (process.platform !== 'win32') {
      assert.equal((await lstat(join(dest, 's'))).mode & 0o7777, 0o755);
    }
  });
});

describe('bounds', () => {
  it('refuses a gzip bomb as soon as it passes the limit', async () => {
    const bomb = tar(Array.from({ length: 50 }, (_, i) => file(`f${i}`, Buffer.alloc(100_000))));
    const packed = gz(bomb);
    assert.ok(packed.length < 20_000);
    const result = await run(bomb, { maxBytes: 1024 * 1024 });
    assert.ok(result.error instanceof ArchiveRefused);
    assert.match(result.error.reason, /bytes once unpacked/);
  });
  it('refuses a size above the limit before reading it', async () => {
    const sizeField = Buffer.alloc(12);
    sizeField[0] = 0x80;
    sizeField[6] = 1;
    await refused(tar([entry({ name: 'a', sizeField }, 'x')]), /size past the limit/);
    await refused(tar([pax({ size: String(2 ** 40) }), file('a', 'x')]), /size past the limit/);
  });
  it('refuses too many entries, parents and meta headers included', async () => {
    const many = tar(Array.from({ length: 30 }, (_, i) => dir(`d${i}/`)));
    await refused(many, /more than 20 entries/, { maxEntries: 20 });
    await refused(tar([file('a/b/c/d/e/f/g', 'x')]), /more than 5 entries/, { maxEntries: 5 });
    const metas = tar(Array.from({ length: 10 }, () => pax({ mtime: '1' })));
    await refused(metas, /more than 6 entries/, { maxEntries: 6 });
    await accepted(tar([dir('a/'), file('a/b', 'x')]), { maxEntries: 2 });
  });
  it('refuses a huge pax or GNU header', async () => {
    await refused(tar([pax({ comment: 'x'.repeat(70_000) }), file('a', 'x')]), /larger than 65536/);
    await refused(tar([gnuLong('L', 'y'.repeat(70_000)), file('a', 'x')]), /larger than 65536/);
  });
  it('refuses malformed pax records', async () => {
    await refused(tar([paxRaw('5 path=a\n'), file('x')]), /wrong length|malformed/);
    await refused(tar([paxRaw('99 path=a\n'), file('x')]), /wrong length/);
    await refused(tar([paxRaw('0 path=a\n'), file('x')]), /malformed/);
    await refused(tar([paxRaw('xx path=a\n'), file('x')]), /malformed/);
    await refused(tar([paxRaw('11 nokey_x\n'), file('x')]), /no key/);
    await refused(tar([paxRaw('12 =novalue\n'), file('x')]), /no key/);
    await refused(tar([pax({ size: 'abc' }), file('x')]), /not a number/);
  });
  it('refuses a long-name header with nothing after it', async () => {
    await refused(tar([pax({ path: 'a' })]), /no entry after/);
  });
});

describe('truncation and corruption', () => {
  const good = tar([file('a', 'x'.repeat(1000)), file('b', 'y')]);
  it('refuses a missing end of archive', async () => {
    await refused(tar([file('a', 'x')], false), /truncated/);
    await refused(Buffer.concat([tar([file('a', 'x')], false), Buffer.alloc(512)]), /truncated/);
  });
  it('refuses a tar cut inside a header, a body and before the end', async () => {
    await refused(good.subarray(0, 1024 + 512 + 100), /truncated/);
    await refused(good.subarray(0, 512 + 300), /truncated/);
    await refused(good.subarray(0, 512 + 1024 + 512 + 10), /truncated/);
    await refused(good.subarray(0, 100), /truncated/);
    await refused(Buffer.alloc(0), /truncated/);
  });
  it('refuses data after the end and a half end', async () => {
    await refused(Buffer.concat([good, file('late', 'x')]), /after the end/);
    await refused(
      Buffer.concat([tar([file('a', 'x')], false), Buffer.alloc(512), file('z')]),
      /end/,
    );
  });
  it('refuses a cut or corrupt gzip', async () => {
    const packed = gzipSync(good);
    await refused(packed.subarray(0, packed.length - 10), /compressed data/, {}, { raw: true });
    await refused(packed.subarray(0, 12), /compressed data|truncated/, {}, { raw: true });
    await refused(Buffer.from('this is not gzip at all'), /compressed data/, {}, { raw: true });
    const damaged = Buffer.from(packed);
    damaged[damaged.length - 12] = (damaged[damaged.length - 12] as number) ^ 0xff;
    const result = await run(damaged, {}, { raw: true });
    assert.ok(result.error instanceof ArchiveRefused);
  });
  it('lets a failing source error through as it is', async () => {
    const base = await mkdtemp(join(root, 'source-'));
    await mkdir(join(base, 'dest'));
    async function* failing(): AsyncGenerator<Uint8Array> {
      yield gz(good).subarray(0, 20);
      throw new Error('connection reset');
    }
    await assert.rejects(unpackTarGz(failing(), join(base, 'dest')), /connection reset/);
  });
});

describe('links', () => {
  it('refuses absolute, empty and NUL targets', async () => {
    await refused(tar([symlinkEntry('l', '/etc')]), /absolute link/);
    await refused(tar([entry({ name: 'l', type: '2' })]), /no target/);
    await refused(tar([pax({ linkpath: 'a\0b' }), symlinkEntry('l', 'x')]), /NUL/);
    await refused(tar([pax({ linkpath: 'a'.repeat(1025) }), symlinkEntry('l', 'x')]), /too long/);
  });
  it('refuses targets that leave the folder', async () => {
    await refused(tar([symlinkEntry('a', '../x')]), /leaves the folder/);
    await refused(tar([dir('d/'), symlinkEntry('d/a', '../../x')]), /leaves the folder/);
    await refused(tar([symlinkEntry('a', 'x/../../y')]), /leaves the folder/);
  });
  it('refuses a chain that leaves through other links', async () => {
    await refused(tar([symlinkEntry('b', '.'), symlinkEntry('a', 'b/../x')]), /leaves the folder/);
    await refused(tar([symlinkEntry('a', 'b/../x'), symlinkEntry('b', '.')]), /leaves the folder/);
    await refused(
      tar([dir('d/'), symlinkEntry('d/up', '..'), symlinkEntry('l', 'd/up/..')]),
      /leaves the folder/,
    );
    await refused(
      tar([symlinkEntry('one', 'two/..'), symlinkEntry('two', 'one'), symlinkEntry('x', 'one/..')]),
      /./,
    );
  });
  it('refuses loops', async () => {
    await refused(tar([symlinkEntry('a', 'b'), symlinkEntry('b', 'a')]), /loops/);
    await refused(tar([symlinkEntry('a', 'a/x')]), /loops/);
  });
  it('refuses writing through a link', async () => {
    await refused(
      tar([symlinkEntry('l', 'd'), dir('d/'), file('l/f', 'x')]),
      /parent .* is a link/,
    );
    await refused(
      tar([dir('d/'), symlinkEntry('l', 'd'), file('l/f', 'x')]),
      /parent .* is a link/,
    );
    await refused(tar([symlinkEntry('l', 'd'), dir('l/')]), /parent|repeated/);
    await refused(tar([symlinkEntry('l', 'd'), symlinkEntry('l/m', 'x')]), /parent .* is a link/);
    await refused(tar([symlinkEntry('l', '/etc'), file('l/passwd', 'x')]), /absolute link/);
  });
  it('accepts targets that stay inside, dangling ones too', async (t) => {
    const archive = tar([
      dir('sub/'),
      file('sub/real.txt', 'real'),
      symlinkEntry('a', 'sub/../x'),
      symlinkEntry('to-dir', 'sub'),
      symlinkEntry('through', 'to-dir/real.txt'),
      symlinkEntry('sub/back', '../sub/real.txt'),
      symlinkEntry('self-dir', '.'),
      symlinkEntry('same', 'self-dir/sub/real.txt'),
    ]);
    const { dest } = await accepted(archive);
    if (!canSymlink) return t.skip('symlink() is not allowed here');
    assert.equal((await readlink(join(dest, 'a'))).replaceAll('\\', '/'), 'sub/../x');
    assert.equal(await readFile(join(dest, 'through'), 'utf8'), 'real');
    assert.equal(await readFile(join(dest, 'same'), 'utf8'), 'real');
  });
  it('creates links last and never through one', async (t) => {
    if (!canSymlink) return t.skip('symlink() is not allowed here');
    const { dest } = await accepted(
      tar([symlinkEntry('l', 'd'), dir('d/'), file('d/f', 'inside'), file('g', 'x')]),
    );
    assert.equal(await readFile(join(dest, 'l/f'), 'utf8'), 'inside');
    assert.ok((await lstat(join(dest, 'l'))).isSymbolicLink());
  });
  it('writes nothing outside when a link names a sibling folder', async () => {
    await refused(
      tar([symlinkEntry('l', '../sentinel'), file('l/pwned', 'x')]),
      /parent .* is a link/,
    );
  });
});

void END;

describe("the API's own test app archive", () => {
  it('unpacks: a flat ustar archive with no folder entries, stored gzip blocks', async () => {
    const { testAppArtifact } = await import('./testing/cloud-test-app.ts');
    const { mkdtemp, readFile, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const dir = await mkdtemp(join(tmpdir(), 'cq-testapp-'));
    try {
      const { bytes } = testAppArtifact();
      await unpackTarGz(
        (async function* () {
          yield bytes;
        })(),
        dir,
      );
      assert.match(await readFile(join(dir, 'server.js'), 'utf8'), /Codeqlick test app/);
      assert.match(await readFile(join(dir, 'package.json'), 'utf8'), /codeqlick-test-app/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('hostile work and names the file system refuses', () => {
  it('refuses chained links that would take for ever to check, and stays quick', async () => {
    // Thirty-nine links each pointing at the next through five hundred parts, then many short ones.
    const filler = '/' + Array.from({ length: 500 }, () => 'a').join('/');
    const parts: Buffer[] = [];
    for (let i = 1; i <= 39; i += 1)
      parts.push(
        pax({ linkpath: (i < 39 ? `l${i + 1}` : 'z') + filler }),
        symlinkEntry(`l${i}`, 'x'),
      );
    for (let i = 0; i < 3000; i += 1) parts.push(symlinkEntry(`s${i}`, 'l1'));
    const began = Date.now();
    await refused(tar(parts), /too much work/);
    assert.ok(Date.now() - began < 20_000, `took ${Date.now() - began} ms`);
  });

  it('gives the event loop turns while it checks links', async () => {
    const parts: Buffer[] = [];
    for (let i = 0; i < 10_000; i += 1) parts.push(symlinkEntry(`s${i}`, 'a/b/c/d/e/f/g/h'));
    let worst = 0;
    let last = Date.now();
    const timer = setInterval(() => {
      worst = Math.max(worst, Date.now() - last);
      last = Date.now();
    }, 5);
    await accepted(tar(parts));
    clearInterval(timer);
    assert.ok(worst < 1500, `the loop was blocked ${worst} ms`);
  });

  it('refuses a part of a name over 255 bytes, a path or link over its limit in bytes', async () => {
    await refused(tar([pax({ path: 'a'.repeat(256) }), file('x', 'x')]), /part of a name/);
    await refused(tar([pax({ path: '\u6f22'.repeat(100) }), file('x', 'x')]), /part of a name/);
    // Few characters, but over the limit in bytes: ten parts of 240 bytes.
    const wide = Array.from({ length: 10 }, () => '\u6f22'.repeat(80)).join('/');
    await refused(tar([pax({ path: wide }), file('x', 'x')]), /longer than/);
    await refused(tar([pax({ linkpath: wide }), symlinkEntry('l', 'x')]), /too long/);
  });

  it('a path the file system refuses is a refusal, not a retry', async (t) => {
    if (process.platform !== 'linux') return t.skip('Linux names only');
    const long = Array.from({ length: 24 }, () => 'd'.repeat(200)).join('/');
    const result = await run(tar([pax({ path: `${long}/f` }), file('x', 'x')]), {
      maxPathBytes: 100_000,
      maxPathChars: 100_000,
    });
    assert.ok(result.error instanceof ArchiveRefused, String(result.error));
  });
});
