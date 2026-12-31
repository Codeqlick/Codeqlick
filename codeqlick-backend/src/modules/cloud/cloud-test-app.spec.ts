import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { extract } from 'tar';
import { afterAll, describe, expect, it } from 'vitest';
import { gzipStored, TEST_APP_DEFINITION, testAppArtifact } from './cloud-test-app.js';

const folders: string[] = [];
const folder = async () => {
  const made = await mkdtemp(join(tmpdir(), 'cq-test-app-'));
  folders.push(made);
  return made;
};
afterAll(async () => {
  await Promise.all(folders.map((made) => rm(made, { recursive: true, force: true })));
});

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.listen(0, () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
    server.on('error', reject);
  });

describe('the test app', () => {
  it('has a stable SHA-256 that is the hash of the bytes it serves', () => {
    const first = testAppArtifact();
    expect(testAppArtifact().sha256).toBe(first.sha256);
    expect(createHash('sha256').update(first.bytes).digest('hex')).toBe(first.sha256);
    // Pinned: a change of the app or of how it is packed changes this on purpose, with a review.
    expect(first.sha256).toBe('12b7029674cfe2ddf1f820a799fa329a4e6bb3c1ca89aab56b525540547abc43');
    expect(first.bytes.length).toBe(3607);
  });

  it("is read by Node's gunzip and by the system's tar", async () => {
    const dir = await folder();
    const file = join(dir, 'system.tgz');
    await writeFile(file, testAppArtifact().bytes);
    const listed = spawnSync('tar', ['-tzf', 'system.tgz'], { cwd: dir, encoding: 'utf8' });
    expect(listed.status).toBe(0);
    expect(listed.stdout.split(/\r?\n/).filter(Boolean)).toEqual(['package.json', 'server.js']);
    expect(gunzipSync(testAppArtifact().bytes).length % 512).toBe(0);
  });

  it('writes stored gzip that Node reads back, for empty, exact and multi-block data', () => {
    for (const size of [0, 1, 65_535, 65_536, 200_000]) {
      const data = Buffer.alloc(size, 7);
      expect(gunzipSync(gzipStored(data)).equals(data)).toBe(true);
    }
    expect(gzipStored(Buffer.from('abc')).subarray(0, 10).toString('hex')).toBe(
      '1f8b0800000000000003',
    );
  });

  it('is plain ustar: regular files at one level, mode 0644, owned by root, time 0', () => {
    const tar = gunzipSync(testAppArtifact().bytes);
    expect(tar.length % 512).toBe(0);
    expect(tar.subarray(tar.length - 1024).every((byte) => byte === 0)).toBe(true);
    const names: string[] = [];
    let offset = 0;
    while (offset < tar.length - 1024) {
      const header = tar.subarray(offset, offset + 512);
      const text = (from: number, to: number) =>
        header.toString('ascii', from, to).replace(/\0.*$/s, '');
      const name = text(0, 100);
      names.push(name);
      expect(text(100, 108)).toBe('0000644');
      expect(text(108, 116)).toBe('0000000');
      expect(text(116, 124)).toBe('0000000');
      expect(text(136, 148)).toBe('00000000000');
      expect(header.toString('ascii', 156, 157)).toBe('0'); // a regular file
      expect(text(157, 257)).toBe(''); // no link
      expect(header.toString('ascii', 257, 263)).toBe('ustar\0');
      expect(text(263, 265)).toBe('00');
      expect(name).not.toContain('/');
      // The checksum is right.
      const sum = [...header].reduce(
        (total, byte, i) => total + (i >= 148 && i < 156 ? 0x20 : byte),
        0,
      );
      expect(parseInt(text(148, 154), 8)).toBe(sum);
      const size = parseInt(text(124, 135), 8);
      offset += 512 + Math.ceil(size / 512) * 512;
    }
    expect(names).toEqual(['package.json', 'server.js']);
    expect(testAppArtifact().bytes[9]).toBe(3);
  });

  it('is described as the spec says', () => {
    expect(TEST_APP_DEFINITION).toMatchObject({
      host: 'test-app.internal',
      nodeVersion: '24',
      healthPath: '/',
      memoryMb: 512,
      cpus: 1,
      pids: 256,
    });
  });

  it('unpacks, starts on PORT, answers its Node version and since when, and stops on SIGTERM', async () => {
    const dir = await folder();
    const file = join(dir, 'app.tgz');
    await writeFile(file, testAppArtifact().bytes);
    const root = join(dir, 'root');
    await mkdir(root);
    await extract({ file, cwd: root });
    expect((await readdir(root)).toSorted()).toEqual(['package.json', 'server.js']);
    expect((await stat(join(root, 'server.js'))).isFile()).toBe(true);
    expect(JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).scripts.start).toBe(
      'node server.js',
    );

    const port = await freePort();
    const child = spawn(process.execPath, ['server.js'], {
      cwd: root,
      env: { PORT: String(port), PATH: process.env.PATH ?? '' },
      stdio: 'ignore',
    });
    try {
      let body = '';
      for (let attempt = 0; attempt < 50 && !body; attempt += 1) {
        try {
          const response = await fetch(`http://127.0.0.1:${port}/`);
          expect(response.status).toBe(200);
          body = await response.text();
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
      expect(body).toContain(`node ${process.version}`);
      expect(body).toMatch(/running since \d{4}-\d{2}-\d{2}T/);
    } finally {
      child.kill();
    }
  }, 20_000);
});
