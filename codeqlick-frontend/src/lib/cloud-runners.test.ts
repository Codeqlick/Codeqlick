import { describe, expect, it } from 'vitest';
import type { CloudRunner } from '@/lib/api/cloud';
import {
  freeMachines,
  instanceTone,
  doneAgrees,
  isSettling,
  oneLine,
  megabytesToBytes,
  normaliseFingerprint,
  refusedRunnerFields,
  runnerClash,
  runnerFieldErrorKey,
  settlingKey,
  runnerErrorKey,
  showsReason,
} from './cloud-runners';

type Instance = CloudRunner['instances'][number];

function instance(state: Instance['state']): Instance {
  return {
    id: 'i',
    testApp: true,
    state,
    restarts: null,
    startedAt: null,
    memoryBytes: null,
    exitCode: null,
    error: null,
    output: null,
    reportedAt: null,
  };
}

function runner(over: Partial<CloudRunner> = {}): CloudRunner {
  return {
    id: 'r',
    name: 'Server',
    machine: 'OWNER',
    address: '10.0.0.2',
    trusted: true,
    state: 'ok',
    lastSeenAt: null,
    version: null,
    memoryFreeMb: null,
    diskFreeMb: null,
    error: null,
    strayInstances: 0,
    places: 7,
    instances: [],
    createdAt: '2026-12-30T10:00:00.000Z',
    ...over,
  };
}

describe('normaliseFingerprint', () => {
  const hex = 'ab'.repeat(32);
  it('takes 64 hexadecimal characters, in any case, with stray spaces', () => {
    expect(normaliseFingerprint(` ${hex.toUpperCase()}\n`)).toBe(hex);
    expect(normaliseFingerprint(`${hex.slice(0, 32)} ${hex.slice(32)}`)).toBe(hex);
  });
  it('refuses anything else', () => {
    expect(normaliseFingerprint('')).toBeNull();
    expect(normaliseFingerprint(hex.slice(1))).toBeNull();
    expect(normaliseFingerprint(`${hex}0`)).toBeNull();
    expect(normaliseFingerprint(`${'g'.repeat(64)}`)).toBeNull();
  });
});

describe('freeMachines', () => {
  it('lists only the machines nobody has taken', () => {
    expect(freeMachines([])).toEqual(['OWNER', 'USERS']);
    expect(freeMachines([runner({ machine: 'OWNER' })])).toEqual(['USERS']);
    expect(freeMachines([runner(), runner({ machine: 'USERS' })])).toEqual([]);
  });
});

describe('isSettling', () => {
  it('is true while a working machine has an app that is not there yet or is changing', () => {
    for (const state of [null, 'preparing', 'starting', 'stopping'] as const) {
      expect(isSettling([runner({ instances: [instance(state)] })])).toBe(true);
    }
  });
  it('is false once every app has settled', () => {
    for (const state of ['running', 'failed', 'crashed'] as const) {
      expect(isSettling([runner({ instances: [instance(state)] })])).toBe(false);
    }
    expect(isSettling([])).toBe(false);
  });
  it('never waits for a machine that does not answer', () => {
    for (const state of ['silent', 'never', 'untrusted'] as const) {
      expect(isSettling([runner({ state, instances: [instance(null)] })])).toBe(false);
    }
  });
});

describe('settlingKey and strays', () => {
  it('counts the strays of a working machine as settling, not those of a silent one', () => {
    expect(isSettling([runner({ strayInstances: 1 })])).toBe(true);
    expect(isSettling([runner({ strayInstances: 1, state: 'silent' })])).toBe(false);
  });
  it('changes when the apps change, not when the number of strays does', () => {
    expect(settlingKey([runner()])).not.toBe(
      settlingKey([runner({ instances: [instance('running')] })]),
    );
    expect(settlingKey([runner()])).toBe(settlingKey([runner({ strayInstances: 3 })]));
  });
});

describe('runnerFieldErrorKey', () => {
  it('names the fields the API can refuse', () => {
    expect(runnerFieldErrorKey('address')).toBe('badAddress');
    expect(runnerFieldErrorKey('fingerprint')).toBe('badFingerprint');
    expect(runnerFieldErrorKey('machine')).toBe('invalid');
  });
});

describe('runnerErrorKey', () => {
  it('tells the API refusals apart', () => {
    expect(runnerErrorKey(409, 'That machine, address or fingerprint already exists')).toBe(
      'exists',
    );
    expect(runnerErrorKey(409, 'The machine still has apps: stop them first')).toBe('hasApps');
    expect(runnerErrorKey(409, 'The test app is already there')).toBe('testAppExists');
    expect(runnerErrorKey(409, 'The machine has no place left')).toBe('full');
    expect(runnerErrorKey(404, 'The test app is not there')).toBe('testAppMissing');
    expect(runnerErrorKey(404, 'Machine not found')).toBe('notFound');
    expect(runnerErrorKey(400, 'Validation failed')).toBe('invalid');
    expect(runnerErrorKey(503, 'API unreachable')).toBe('failed');
  });
});

describe('small helpers', () => {
  it('maps states to tones', () => {
    expect(instanceTone('running')).toBe('success');
    expect(instanceTone('failed')).toBe('danger');
    expect(instanceTone('crashed')).toBe('danger');
    expect(instanceTone('starting')).toBe('warning');
    expect(instanceTone(null)).toBe('neutral');
  });
  it('converts megabytes and keeps null', () => {
    expect(megabytesToBytes(2)).toBe(2_097_152);
    expect(megabytesToBytes(null)).toBeNull();
  });
  it('shows a reason only for crashed and failed apps', () => {
    expect(showsReason('crashed')).toBe(true);
    expect(showsReason('failed')).toBe(true);
    expect(showsReason('running')).toBe(false);
    expect(showsReason(null)).toBe(false);
  });
});

describe('runnerClash', () => {
  it('names the field another machine already has', () => {
    const taken = [runner({ machine: 'OWNER', address: '10.0.0.2' })];
    expect(runnerClash(taken, { machine: 'OWNER', address: '10.0.0.9' })).toBe('machine');
    expect(runnerClash(taken, { machine: 'USERS', address: ' 10.0.0.2 ' })).toBe('address');
    expect(runnerClash(taken, { machine: 'USERS', address: '10.0.0.9' })).toBeNull();
    expect(runnerClash([], { machine: 'OWNER', address: '10.0.0.2' })).toBeNull();
  });
});

/** The texts the API really sends (cloud-runners-admin.service.ts): a change there must break this. */
describe('runnerErrorKey with the API texts', () => {
  it('maps each refusal of the admin routes', () => {
    const texts: Array<[number, string, string]> = [
      [409, 'That machine, address or fingerprint already exists', 'exists'],
      [409, 'The machine still has apps: stop them first', 'hasApps'],
      [409, 'The test app is already there', 'testAppExists'],
      [409, 'The machine has no place left', 'full'],
      [404, 'The test app is not there', 'testAppMissing'],
      [404, 'Machine not found', 'notFound'],
    ];
    for (const [status, text, key] of texts) expect(runnerErrorKey(status, text)).toBe(key);
  });
});

describe('refusedRunnerFields', () => {
  it('reads the field from the path or from the message prefix', () => {
    expect(
      refusedRunnerFields([{ path: '', message: 'address: An IPv4 or IPv6 address' }]),
    ).toEqual(['address']);
    expect(refusedRunnerFields([{ path: 'fingerprint', message: 'x' }])).toEqual(['fingerprint']);
    expect(refusedRunnerFields([{ path: '', message: 'Nothing to change' }])).toEqual([]);
  });
});

describe('oneLine', () => {
  it('turns line breaks into single spaces', () => {
    expect(oneLine('a\r\n  b\n\nc')).toBe('a b c');
    expect(oneLine('  plain ')).toBe('plain');
  });
});

describe('doneAgrees', () => {
  const trusted = runner({ id: 'r1', trusted: true });
  const untrusted = runner({ id: 'r1', trusted: false, state: 'untrusted' });
  it('shows a result only when the list agrees with it', () => {
    expect(doneAgrees([trusted], 'added', 'r1')).toBe(true);
    expect(doneAgrees([trusted], 'updated', 'r1')).toBe(true);
    expect(doneAgrees([untrusted], 'updated', 'r1')).toBe(false);
    expect(doneAgrees([untrusted], 'untrusted', 'r1')).toBe(true);
    expect(doneAgrees([trusted], 'untrusted', 'r1')).toBe(false);
    expect(doneAgrees([], 'deleted', 'r1')).toBe(true);
    expect(doneAgrees([trusted], 'deleted', 'r1')).toBe(false);
  });
  it('says nothing for an unknown result, a missing id or a missing machine', () => {
    expect(doneAgrees([trusted], '<x>', 'r1')).toBe(false);
    expect(doneAgrees([trusted], 'added', undefined)).toBe(false);
    expect(doneAgrees([], 'added', 'r1')).toBe(false);
  });
});
