import type { Definition } from '../list.ts';

export const ID_A = '1a1a1a1a-1111-4111-8111-11111111aaaa';
export const ID_B = '2b2b2b2b-2222-4222-8222-22222222bbbb';

/** What the API sends for one instance, as JSON (env as an object). */
export function rawInstance(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: ID_A,
    host: 'test-app.apps.example.com',
    nodeVersion: '24',
    startCommand: 'node server.js',
    healthPath: '/health',
    memoryMb: 256,
    cpus: 0.5,
    pids: 256,
    env: { GREETING: 'hello' },
    artifact: { sha256: 'a'.repeat(64), bytes: 1000 },
    ...over,
  };
}

export function definition(over: Partial<Definition> = {}): Definition {
  return {
    id: ID_A,
    host: 'test-app.apps.example.com',
    nodeVersion: 24,
    startCommand: 'node server.js',
    healthPath: '/health',
    memoryMb: 256,
    cpus: 0.5,
    pids: 256,
    env: [['GREETING', 'hello']],
    artifact: { sha256: 'a'.repeat(64), bytes: 1000 },
    ...over,
  };
}
