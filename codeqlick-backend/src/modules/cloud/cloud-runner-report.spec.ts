import { describe, expect, it } from 'vitest';
import {
  cleanReport,
  failureKey,
  cleanText,
  normaliseAddress,
  tokenFingerprint,
} from './cloud-runner-report.js';

const NOW = new Date('2026-12-31T12:00:00Z');
const ID = '3f2b8a6e-1c4d-4e5f-8a9b-0c1d2e3f4a5b';
const ID2 = '3f2b8a6e-1c4d-4e5f-8a9b-0c1d2e3f4a5c';

describe('cleanText', () => {
  it('removes control, bidirectional and zero-width characters, keeping lines and tabs', () => {
    const dirty = 'a\u0000b\u001b[31mc\u202Ed\u2066e\u200Bf\u200Eg\uFEFFh\u0085i\u2028j\tk\nl\r';
    expect(cleanText(dirty, 500)).toBe('ab[31mcdefghij\tk\nl');
  });

  it('removes surrogates that are not part of a pair and keeps real emoji', () => {
    expect(cleanText('a\uD800b\uDC00c\uD83D\uDE00d\uD83D', 500)).toBe('abc\u{1F600}d');
  });

  it('cuts by characters from the start or from the end, never in the middle of an emoji', () => {
    expect(cleanText('x'.repeat(600), 500)).toHaveLength(500);
    expect(cleanText('\u{1F600}'.repeat(10), 3)).toBe('\u{1F600}'.repeat(3));
    expect(cleanText(`${'a'.repeat(5000)}END`, 4000, 'end')?.endsWith('END')).toBe(true);
    expect(cleanText('\u{1F600}'.repeat(10), 3, 'end')).toBe('\u{1F600}'.repeat(3));
  });

  it('gives null for what is not text or is empty once cleaned', () => {
    expect(cleanText(12, 500)).toBeNull();
    expect(cleanText({ toString: () => 'x' }, 500)).toBeNull();
    expect(cleanText('\u0000\u200B  ', 500)).toBeNull();
  });
});

describe('cleanReport', () => {
  it('takes a good report as it is', () => {
    const report = cleanReport(
      {
        version: '1.4.2',
        startedAt: '2026-12-31T08:00:00Z',
        memoryFreeMb: 2048,
        diskFreeMb: 30_000,
        error: null,
        instances: [
          {
            id: ID,
            state: 'crashed',
            restarts: 2,
            startedAt: '2026-12-31T11:00:00Z',
            memoryBytes: 1_000_000,
            exitCode: 137,
            error: 'It was killed',
            output: 'line 1\nline 2',
          },
        ],
      },
      NOW,
    );
    expect(report).toMatchObject({
      version: '1.4.2',
      memoryFreeMb: 2048,
      diskFreeMb: 30_000,
      error: null,
      invalidEntries: 0,
    });
    expect(report?.instances).toEqual([
      {
        id: ID,
        state: 'crashed',
        restarts: 2,
        startedAt: new Date('2026-12-31T11:00:00Z'),
        memoryBytes: 1_000_000,
        exitCode: 137,
        error: 'It was killed',
        output: 'line 1\nline 2',
      },
    ]);
  });

  it('refuses only a body that is not an object', () => {
    for (const body of [null, 'x', 3, [], undefined]) expect(cleanReport(body, NOW)).toBeNull();
    expect(cleanReport({}, NOW)?.instances).toEqual([]);
  });

  it('drops a version that does not match its pattern or is too long', () => {
    expect(cleanReport({ version: '1.0.0-rc.1+b5' }, NOW)?.version).toBe('1.0.0-rc.1+b5');
    expect(cleanReport({ version: '1 0' }, NOW)?.version).toBeNull();
    expect(cleanReport({ version: 'a'.repeat(41) }, NOW)?.version).toBeNull();
    expect(cleanReport({ version: '1.0\u202E' }, NOW)?.version).toBeNull();
    expect(cleanReport({ version: 7 }, NOW)?.version).toBeNull();
  });

  it('does not store numbers that are not finite or out of range', () => {
    const report = cleanReport(
      {
        memoryFreeMb: -1,
        diskFreeMb: 2 ** 40,
        instances: [
          {
            id: ID,
            state: 'running',
            restarts: -3,
            memoryBytes: Number.POSITIVE_INFINITY,
            exitCode: 100_000,
          },
          { id: ID2, state: 'running', restarts: '5', memoryBytes: Number.NaN, exitCode: 1e308 },
        ],
      },
      NOW,
    );
    expect(report?.memoryFreeMb).toBeNull();
    expect(report?.diskFreeMb).toBeNull();
    for (const instance of report?.instances ?? []) {
      expect(instance).toMatchObject({ restarts: null, memoryBytes: null, exitCode: null });
    }
    expect(cleanReport({ memoryFreeMb: 12.9 }, NOW)?.memoryFreeMb).toBe(12);
  });

  it('does not store dates that are invalid or in the future', () => {
    const report = cleanReport(
      {
        startedAt: '2027-01-01T00:00:00Z',
        instances: [
          { id: ID, state: 'running', startedAt: '2999-01-01T00:00:00Z' },
          { id: ID2, state: 'running', startedAt: 'not a date' },
        ],
      },
      NOW,
    );
    expect(report?.startedAt).toBeNull();
    expect(report?.instances.map((instance) => instance.startedAt)).toEqual([null, null]);
    expect(cleanReport({ startedAt: NOW.toISOString() }, NOW)?.startedAt).toEqual(NOW);
  });

  it('ignores a repeated id and counts entries that cannot be anyone as invalid', () => {
    const report = cleanReport(
      {
        instances: [
          { id: ID, state: 'running', restarts: 1 },
          { id: ID.toUpperCase(), state: 'crashed', restarts: 9 },
          { id: '../../etc', state: 'running' },
          { state: 'running' },
          'x',
          null,
        ],
      },
      NOW,
    );
    expect(report?.instances).toHaveLength(1);
    expect(report?.instances[0]).toMatchObject({ id: ID, state: 'running', restarts: 1 });
    expect(report?.invalidEntries).toBe(4);
  });

  it('stores nothing of a state that does not exist, but the id is still a report', () => {
    const report = cleanReport({ instances: [{ id: ID, state: 'exploded', restarts: 3 }] }, NOW);
    expect(report?.instances).toEqual([expect.objectContaining({ id: ID, state: null })]);
  });

  it('keeps output only for crashed or failed, cut at 4000 characters from the end', () => {
    const output = `${'x'.repeat(10_000)}LAST`;
    const report = cleanReport(
      {
        instances: [
          { id: ID, state: 'crashed', output },
          { id: ID2, state: 'running', output },
        ],
      },
      NOW,
    );
    expect(report?.instances[0]?.output).toHaveLength(4000);
    expect(report?.instances[0]?.output?.endsWith('LAST')).toBe(true);
    expect(report?.instances[1]?.output).toBeNull();
  });

  it('cleans the error of the machine and of an instance', () => {
    const report = cleanReport(
      {
        error: `Docker\u202E is down\u0000${'!'.repeat(900)}`,
        instances: [{ id: ID, state: 'failed', error: '\uD800oops' }],
      },
      NOW,
    );
    expect(report?.error).toHaveLength(500);
    expect(report?.error?.startsWith('Docker is down!')).toBe(true);
    expect(report?.instances[0]?.error).toBe('oops');
  });
});

describe('dates and the number of entries', () => {
  it('does not store dates before 2020 (PostgreSQL refuses year 0 and the negative ones)', () => {
    for (const date of [
      '0000-01-01T00:00:00Z',
      '-000001-01-01T00:00:00Z',
      '1999-12-31T23:59:59Z',
    ]) {
      const report = cleanReport(
        { startedAt: date, instances: [{ id: ID, state: 'running', startedAt: date }] },
        NOW,
      );
      expect(report?.startedAt).toBeNull();
      expect(report?.instances[0]?.startedAt).toBeNull();
    }
    expect(cleanReport({ startedAt: '2020-01-01T00:00:00Z' }, NOW)?.startedAt).toEqual(
      new Date('2020-01-01T00:00:00Z'),
    );
  });

  it('looks at 16 distinct valid entries at most, strays among them', () => {
    const ids = Array.from(
      { length: 17 },
      (_, i) => `3f2b8a6e-1c4d-4e5f-8a9b-0c1d2e3f40${(i + 10).toString()}`,
    );
    const report = cleanReport({ instances: ids.map((id) => ({ id, state: 'running' })) }, NOW);
    expect(report?.instances.map((entry) => entry.id)).toEqual(ids.slice(0, 16));
    // Repeats and invalid entries don't use up the 16.
    const mixed = cleanReport(
      {
        instances: [
          { id: ids[0], state: 'running' },
          { id: ids[0] },
          'x',
          ...ids.slice(1, 17).map((id) => ({ id, state: 'running' })),
        ],
      },
      NOW,
    );
    expect(mixed?.instances).toHaveLength(16);
    expect(mixed?.invalidEntries).toBe(1);
  });
});

describe('failureKey', () => {
  it('keeps an IPv4 address and takes the /64 of an IPv6 one', () => {
    expect(failureKey('10.0.0.2')).toBe('10.0.0.2');
    expect(failureKey('2001:db8:1:2:aaaa::1')).toBe('2001:0db8:0001:0002::/64');
    expect(failureKey('2001:db8:1:2:ffff:0:0:9')).toBe('2001:0db8:0001:0002::/64');
    expect(failureKey('2001:db8::1')).toBe('2001:0db8:0000:0000::/64');
    expect(failureKey('::1')).toBe('0000:0000:0000:0000::/64');
  });
});

describe('addresses and fingerprints', () => {
  it('puts the same address in one form', () => {
    expect(normaliseAddress('::ffff:10.0.0.2')).toBe('10.0.0.2');
    expect(normaliseAddress(' 10.0.0.2 ')).toBe('10.0.0.2');
    expect(normaliseAddress('2001:0DB8:0:0:0:0:0:1')).toBe('2001:db8::1');
    expect(normaliseAddress('example.com')).toBeNull();
    expect(normaliseAddress('')).toBeNull();
    expect(normaliseAddress(undefined)).toBeNull();
  });

  it('is the SHA-256 in hex', () => {
    expect(tokenFingerprint('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});
