import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { InvalidList, parseAnswer, parseList, validHost } from './list.ts';
import { ID_A, ID_B, rawInstance } from './testing/fixtures.ts';

const refuses = (body: unknown, pattern: RegExp) =>
  assert.throws(
    () => parseList(body),
    (error: unknown) => {
      assert.ok(error instanceof InvalidList);
      assert.match(error.message, pattern);
      return true;
    },
  );

const one = (over: Record<string, unknown>) => ({ instances: [rawInstance(over)] });

describe('the API answer', () => {
  it('accepts a good list and sorts the variables', () => {
    const [item] = parseList({
      instances: [
        rawInstance({
          env: { B: '2', A: '1' },
          unknown: 'ignored',
          artifact: { sha256: 'b'.repeat(64), bytes: 5, extra: 1 },
        }),
      ],
    });
    assert.deepEqual(item?.env, [
      ['A', '1'],
      ['B', '2'],
    ]);
    assert.equal('unknown' in (item ?? {}), false);
  });

  it('accepts an empty list and variables with line breaks', () => {
    assert.deepEqual(parseList({ instances: [] }), []);
    const [item] = parseList(one({ env: { X: 'a\nb' } }));
    assert.deepEqual(item?.env, [['X', 'a\nb']]);
  });

  it('takes the Node version and the variables only in the API form', () => {
    assert.equal(parseList(one({ nodeVersion: '22' }))[0]?.nodeVersion, 22);
    refuses(one({ nodeVersion: 22 }), /nodeVersion/);
    refuses(one({ nodeVersion: '18' }), /nodeVersion/);
    refuses(one({ env: [{ name: 'X', value: '1' }] }), /env must be/);
  });

  it('refuses what is not { instances: [] }', () => {
    for (const body of [null, 1, 'x', [], {}, { instances: {} }, { instances: 'x' }])
      refuses(body, /must be \{ instances/);
  });

  it('refuses more than eight instances', () => {
    const many = Array.from({ length: 9 }, (_, i) =>
      rawInstance({
        id: `00000000-0000-4000-8000-00000000000${i}`,
        host: `h${i}.example.com`,
        memoryMb: 64,
      }),
    );
    refuses({ instances: many }, /more than 8/);
  });

  it('refuses more than 4096 MB between them', () => {
    const three = [0, 1, 2].map((i) =>
      rawInstance({
        id: `00000000-0000-4000-8000-00000000000${i}`,
        host: `h${i}.example.com`,
        memoryMb: 2048,
      }),
    );
    refuses({ instances: three }, /4096 MB/);
  });

  it('refuses a repeated id and a repeated host', () => {
    refuses(
      { instances: [rawInstance(), rawInstance({ host: 'other.example.com' })] },
      /id is repeated/,
    );
    refuses({ instances: [rawInstance(), rawInstance({ id: ID_B })] }, /host is repeated/);
  });

  it('refuses an instance that is not an object', () => {
    refuses({ instances: [null] }, /must be an object/);
    refuses({ instances: [[]] }, /must be an object/);
  });

  it('refuses an id that is not a lowercase UUID', () => {
    for (const id of ['x', ID_A.toUpperCase(), `${ID_A}0`, '../etc', 1, null])
      refuses(one({ id }), /id must be a UUID/);
  });

  it('refuses hosts that are not plain host names', () => {
    for (const host of [
      '',
      'UPPER.example.com',
      'a b.example.com',
      'a/b.example.com',
      'a:80.example.com',
      '-a.example.com',
      'a..example.com',
      '10.0.0.1',
      '192.168.1.1',
      `${'a'.repeat(64)}.example.com`,
      `${'a.'.repeat(130)}com`,
      'ünï.example.com',
      'a.example.com.',
      3,
    ])
      refuses(one({ host }), /host must be a plain host name/);
    assert.equal(validHost('my-app.apps.example.com'), true);
    assert.equal(validHost('localhost'), true);
  });

  it('refuses a Node version that is not 20, 22 or 24', () => {
    for (const nodeVersion of [18, 21, 25, '24.1', 'latest', null, 24.5])
      refuses(one({ nodeVersion }), /nodeVersion/);
  });

  it('refuses a start command that is empty, too long or has a NUL', () => {
    for (const startCommand of ['', '   ', 'x'.repeat(301), 'a\0b', 5])
      refuses(one({ startCommand }), /startCommand/);
    assert.equal(parseList(one({ startCommand: 'x'.repeat(300) })).length, 1);
    assert.equal(parseList(one({ startCommand: 'a\nb' })).length, 1);
  });

  it('refuses a health path that could name another host or break the request line', () => {
    for (const healthPath of [
      '',
      'health',
      '/a b',
      '/a\r\nHost: x',
      '/a\tb',
      '/é',
      `/${'a'.repeat(200)}`,
      '/a\0',
      5,
    ])
      refuses(one({ healthPath }), /healthPath/);
    // Accepted as text, but only ever sent as the path of a request, never joined into a URL.
    assert.equal(parseList(one({ healthPath: '//127.0.0.1:2019/' })).length, 1);
    assert.equal(parseList(one({ healthPath: `/${'a'.repeat(199)}` })).length, 1);
  });

  it('refuses limits above the ones written in the runner', () => {
    refuses(one({ memoryMb: 2049 }), /memoryMb/);
    refuses(one({ memoryMb: 63 }), /memoryMb/);
    refuses(one({ memoryMb: 100.5 }), /memoryMb/);
    refuses(one({ cpus: 2.1 }), /cpus/);
    refuses(one({ cpus: 0 }), /cpus/);
    refuses(one({ cpus: Number.NaN }), /cpus/);
    refuses(one({ cpus: '1' }), /cpus/);
    refuses(one({ pids: 1025 }), /pids/);
    refuses(one({ pids: 1 }), /pids/);
    // Under gVisor a Node app peaks at 98 processes and a limit of 32 never starts it.
    refuses(one({ pids: 63 }), /pids/);
    assert.equal(parseList(one({ pids: 64 }))[0]?.pids, 64);
    refuses(one({ pids: null }), /pids/);
    refuses(one({ memoryMb: undefined }), /memoryMb/);
  });

  it('refuses names of variables that are not names', () => {
    for (const name of ['1A', 'A-B', 'A B', '', 'A\0', 'É', 'A=B']) {
      refuses(one({ env: { [name]: 'x' } }), /name|NUL/);
    }
  });

  it('refuses values that are not text, or have a NUL, and repeated names', () => {
    refuses(one({ env: { A: 1 } }), /variable A/);
    refuses(one({ env: { A: 'a\0b' } }), /variable A/);
    refuses(one({ env: { A: null } }), /variable A/);
    refuses(one({ env: { '1A': '1' } }), /invalid name/);
    refuses(one({ env: 'A=1' }), /env must be/);
    refuses(one({ env: null }), /env must be/);
  });

  it('refuses variables over 64 KB between them, and keeps __proto__ a plain name', () => {
    refuses(one({ env: { A: 'x'.repeat(40_000), B: 'y'.repeat(30_000) } }), /64 KB/);
    const parsed = parseList({
      instances: [rawInstance({ env: JSON.parse('{"__proto__":"x","A":"1"}') })],
    });
    assert.deepEqual(parsed[0]?.env, [
      ['A', '1'],
      ['__proto__', 'x'],
    ]);
    assert.equal(({} as Record<string, unknown>).x, undefined);
  });

  it('refuses an artifact that is malformed or too large', () => {
    refuses(one({ artifact: null }), /artifact must be/);
    refuses(one({ artifact: { sha256: 'A'.repeat(64), bytes: 1 } }), /sha256/);
    refuses(one({ artifact: { sha256: 'a'.repeat(63), bytes: 1 } }), /sha256/);
    refuses(one({ artifact: { sha256: 'a'.repeat(64), bytes: 0 } }), /bytes/);
    refuses(one({ artifact: { sha256: 'a'.repeat(64), bytes: 250 * 1024 * 1024 + 1 } }), /bytes/);
    refuses(one({ artifact: { sha256: 'a'.repeat(64), bytes: 1.5 } }), /bytes/);
    assert.equal(
      parseList(one({ artifact: { sha256: 'a'.repeat(64), bytes: 250 * 1024 * 1024 } })).length,
      1,
    );
  });

  it('refuses an answer over 1 MB and one that is not JSON', () => {
    assert.throws(
      () => parseAnswer(`{"instances":[],"pad":"${'x'.repeat(1024 * 1024)}"}`),
      /over 1 MB/,
    );
    assert.throws(() => parseAnswer('{'), /not JSON/);
    assert.deepEqual(parseAnswer('{"instances":[]}'), []);
  });

  it('refuses the whole answer when one instance is wrong', () => {
    refuses(
      { instances: [rawInstance(), rawInstance({ id: ID_B, host: 'b.example.com', pids: 0 })] },
      /pids/,
    );
  });
});

describe('the API as built', () => {
  it('accepts its exact answer: nodeVersion as text, env as an object, the test app host', () => {
    const [item] = parseList({
      instances: [
        {
          id: ID_A,
          host: 'test-app.internal',
          nodeVersion: '24',
          startCommand: 'node server.js',
          healthPath: '/',
          memoryMb: 512,
          cpus: 1,
          pids: 256,
          env: {},
          artifact: { sha256: 'c'.repeat(64), bytes: 700 },
        },
      ],
    });
    assert.equal(item?.nodeVersion, 24);
    assert.deepEqual(item?.env, []);
  });
});
