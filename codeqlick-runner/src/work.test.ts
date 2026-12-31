import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { Api } from './api.ts';
import type { Definition } from './list.ts';
import type { Settings } from './settings.ts';
import { definition, ID_A, ID_B } from './testing/fixtures.ts';
import { file, gz, tar } from './testing/tar-writer.ts';
import { Work } from './work.ts';

let root = '';
let work: Work;
let archives = new Map<string, Buffer>();
let downloads = 0;

const artifactOf = (text: string) => {
  const data = gz(tar([file('server.js', text)]));
  const sha256 = createHash('sha256').update(data).digest('hex');
  archives.set(sha256, data);
  return { sha256, bytes: data.length };
};

before(async () => {
  root = await mkdtemp(join(tmpdir(), 'cq-work-'));
  const api = {
    download: async (
      _id: string,
      announced: { sha256: string },
      open: () => Promise<{ write(chunk: Uint8Array): Promise<void> }>,
    ) => {
      downloads += 1;
      await (await open()).write(archives.get(announced.sha256) as Buffer);
    },
  } as unknown as Api;
  work = new Work({ workDir: root } as unknown as Settings, api);
  await work.init();
});
after(() => rm(root, { recursive: true, force: true }));

const signal = new AbortController().signal;
const instances = () => readdir(join(root, 'instances'));

describe('the apps disk', () => {
  it('unpacks again when the same app has a new artifact, never running the old code', async () => {
    const first: Definition = definition({ id: ID_A, artifact: artifactOf('old code') });
    await work.prepare(first, signal);
    assert.equal(await readFile(join(work.folder(ID_A), 'server.js'), 'utf8'), 'old code');
    assert.ok(await work.holds(first));
    // Same artifact: nothing is downloaded again.
    const before = downloads;
    await work.prepare(first, signal);
    assert.equal(downloads, before);
    // The list changed the artifact while the runner was down.
    const second: Definition = definition({ id: ID_A, artifact: artifactOf('new code') });
    assert.ok(!(await work.holds(second)));
    await work.prepare(second, signal);
    assert.equal(await readFile(join(work.folder(ID_A), 'server.js'), 'utf8'), 'new code');
    assert.ok((await work.holds(second)) && !(await work.holds(first)));
  });

  it('keeps the marker of what the list holds when it sweeps, and removes the rest', async () => {
    const other: Definition = definition({ id: ID_B, artifact: artifactOf('b') });
    await work.prepare(other, signal);
    assert.deepEqual(await work.sweep(new Set([ID_A])), [ID_B, `${ID_B}.artifact`]);
    assert.deepEqual((await instances()).sort(), [ID_A, `${ID_A}.artifact`]);
  });

  it('only ever names an instance folder: nothing from a label or a list becomes a path', async () => {
    for (const bad of ['', '.', '..', '../x', 'instances', `${ID_A}/..`]) {
      assert.throws(() => work.folder(bad), /UUID/);
      await assert.rejects(work.remove(bad), /UUID/);
    }
    assert.ok((await instances()).includes(ID_A));
  });
});
