import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { coveredFields, HASHED_FIELDS, hashDefinition, sameDefinition } from './hash.ts';
import { definition } from './testing/fixtures.ts';

describe('the hash of a definition', () => {
  it('is stable and does not depend on the order of keys', () => {
    const a = definition();
    const b = { ...definition() };
    const reordered = Object.fromEntries(Object.entries(b).reverse());
    assert.equal(hashDefinition(a), hashDefinition(reordered));
    assert.match(hashDefinition(a), /^[0-9a-f]{64}$/);
  });

  it('ignores the id, and fields it does not know (a newer API)', () => {
    const base = hashDefinition(definition());
    assert.equal(hashDefinition({ ...definition(), brandNew: 'x', replicas: 3 }), base);
    assert.equal(hashDefinition(definition({ id: '2b2b2b2b-2222-4222-8222-22222222bbbb' })), base);
  });

  it('changes with every field it covers', () => {
    const base = hashDefinition(definition());
    const changes = [
      { host: 'other.example.com' },
      { nodeVersion: 22 as const },
      { startCommand: 'node other.js' },
      { healthPath: '/ok' },
      { memoryMb: 512 },
      { cpus: 1 },
      { pids: 300 },
      { env: [['GREETING', 'bye']] as const },
      { artifact: { sha256: 'b'.repeat(64), bytes: 1000 } },
    ];
    for (const change of changes)
      assert.notEqual(hashDefinition(definition(change as never)), base, JSON.stringify(change));
    assert.equal(changes.length, HASHED_FIELDS.length);
  });

  it('leaves an absent field out, so a runner that learns a field replaces nothing', () => {
    const old = definition();
    const label = { hash: hashDefinition(old), fields: coveredFields(old) };
    // The same definition seen by a runner that knows a tenth field the API now sends.
    const richer = { ...old, newField: 'x' };
    assert.equal(sameDefinition(richer, label), true);
    // An old API that sent no `pids`: the container made without it still matches.
    const { pids: _pids, ...without } = old;
    const noPids = { hash: hashDefinition(without), fields: coveredFields(without) };
    assert.ok(!noPids.fields.includes('pids'));
    assert.equal(sameDefinition(without, noPids), true);
    // ... and, comparing only the names the label keeps, a later `pids` does not replace it.
    assert.equal(sameDefinition(old, noPids), true);
  });

  it('compares only the names the label keeps, and refuses a name it does not know', () => {
    const def = definition();
    assert.equal(
      sameDefinition(def, { hash: hashDefinition(def), fields: coveredFields(def) }),
      true,
    );
    assert.equal(
      sameDefinition(definition({ memoryMb: 1024 }), {
        hash: hashDefinition(def),
        fields: coveredFields(def),
      }),
      false,
    );
    assert.equal(
      sameDefinition(def, { hash: hashDefinition(def), fields: [...coveredFields(def), 'future'] }),
      false,
    );
    assert.equal(sameDefinition(def, { hash: 'x', fields: coveredFields(def) }), false);
  });
});
