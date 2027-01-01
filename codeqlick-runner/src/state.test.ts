import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { Store, writeFileAtomic } from './state.ts';
import { definition, ID_B } from './testing/fixtures.ts';

const roots: string[] = [];
async function folder(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'cq-state-'));
  roots.push(dir);
  return dir;
}
after(() => Promise.all(roots.map((dir) => rm(dir, { recursive: true, force: true }))));

describe('the saved state', () => {
  it('writes a file to a temporary name, then renames it, leaving nothing behind', async () => {
    const dir = await folder();
    const target = join(dir, 'x.json');
    await writeFileAtomic(target, '{"a":1}');
    await writeFileAtomic(target, '{"a":2}');
    assert.equal(await readFile(target, 'utf8'), '{"a":2}');
    assert.deepEqual(await readdir(dir), ['x.json']);
  });

  it('keeps the list in a file only its owner reads (it holds the variables)', async () => {
    if (process.platform === 'win32') return;
    const dir = await folder();
    const store = new Store(dir);
    await store.init();
    await store.writeList([definition()]);
    assert.equal((await stat(join(dir, 'list.json'))).mode & 0o777, 0o600);
  });

  it('round-trips a list, line breaks in variables included', async () => {
    const dir = await folder();
    const store = new Store(dir);
    await store.init();
    const list = [definition({ env: [['KEY', '-----BEGIN-----\nabc\n-----END-----']] })];
    await store.writeList(list);
    const saved = await new Store(dir).readList();
    assert.equal(saved.status, 'valid');
    assert.deepEqual(saved.status === 'valid' ? saved.list : null, list);
  });

  it('says there is no list, and that a damaged one is damaged, never that it is empty', async () => {
    const dir = await folder();
    const store = new Store(dir);
    await store.init();
    assert.deepEqual(await store.readList(), { status: 'none' });
    for (const text of ['', '{', 'null', '{"instances":"x"}', '{"instances":[{"id":"x"}]}']) {
      await writeFile(join(dir, 'list.json'), text);
      const saved = await store.readList();
      assert.equal(saved.status, 'corrupt', text);
    }
    // The damaged file is left as it is.
    assert.equal(await readFile(join(dir, 'list.json'), 'utf8'), '{"instances":[{"id":"x"}]}');
  });

  it('remembers the definitions that have run, across restarts, and forgets the gone', async () => {
    const dir = await folder();
    const store = new Store(dir);
    await store.init();
    assert.equal(store.hasRun('a:1'), false);
    await store.markRan('a:1');
    await store.markRan('b:1');
    assert.equal(store.hasRun('a:1'), true);
    const again = new Store(dir);
    await again.init();
    assert.equal(again.hasRun('a:1'), true);
    await again.keepOnly(new Set(['a:1']));
    const third = new Store(dir);
    await third.init();
    assert.equal(third.hasRun('b:1'), false);
    assert.equal(third.hasRun('a:1'), true);
  });

  it('starts with nothing remembered when that file is damaged', async () => {
    const dir = await folder();
    await writeFile(join(dir, 'ran-once.json'), 'not json');
    const store = new Store(dir);
    await store.init();
    assert.equal(store.hasRun('a:1'), false);
    void ID_B;
  });
});

describe('a write that fails', () => {
  it('leaves no temporary file behind', async () => {
    const dir = await folder();
    const target = join(dir, 'x.json');
    // A folder where the file should go: the rename fails after the temporary file is written.
    await import('node:fs/promises').then(({ mkdir }) =>
      mkdir(join(target, 'inside'), { recursive: true }),
    );
    await assert.rejects(writeFileAtomic(target, '{}'));
    assert.deepEqual(await readdir(dir), ['x.json']);
  });
});
