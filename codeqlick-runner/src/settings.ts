import { readFileSync } from 'node:fs';
import { isIPv4 } from 'node:net';
import { isAbsolute, join } from 'node:path';

/**
 * The runner's settings come from the environment (the unit's EnvironmentFile), and the token from
 * a file only root reads: never from the command line, never logged. There is no setting that
 * turns the sandbox off by mistake: the four that exist are named TEST_ONLY, must be given exactly,
 * are logged every minute and appear in the machine's `error`.
 */

export interface Settings {
  apiUrl: string;
  token: string;
  workDir: string;
  stateDir: string;
  /** Caddy's listener: the guest's own address and port. */
  caddyAddress: string;
  caddyPort: number;
  /** The one address Caddy trusts for X-Forwarded-*: the host's end of the bridge. */
  trustedProxy: string;
  caddyAdmin: string;
  dockerSocket: string;
  slice: string;
  cgroupRoot: string;
  /** `runsc` unless a test says otherwise. */
  runtime: string;
  /** Names of the test-only switches that are on; empty in production. */
  testOnly: string[];
  /** Test-only: the slice check is skipped (a machine without the slice). */
  skipSliceCheck: boolean;
  /** How often the sync runs. */
  period: { syncMs: number };
}

export class SettingsError extends Error {}

type Env = Readonly<Record<string, string | undefined>>;

function required(env: Env, name: string): string {
  const value = env[name];
  if (value === undefined || value.trim() === '') throw new SettingsError(`${name} is not set`);
  return value.trim();
}

function absolute(env: Env, name: string, fallback?: string): string {
  const value = (env[name]?.trim() || fallback) ?? '';
  if (!isAbsolute(value) || value.includes('\0') || /(^|\/)\.\.(\/|$)/.test(value))
    throw new SettingsError(`${name} must be an absolute path`);
  return value.replace(/[\\/]+$/, '') || '/';
}

export function readToken(file: string): string {
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch {
    throw new SettingsError(`the token file ${file} cannot be read`);
  }
  const token = raw.trim();
  // Something that fits an Authorization header and nothing else.
  if (!/^[A-Za-z0-9_\-.~+/=]{16,300}$/.test(token))
    throw new SettingsError(`the token file ${file} has no valid token`);
  return token;
}

export function loadSettings(env: Env = process.env): Settings {
  const apiUrl = (env.RUNNER_API_URL?.trim() || 'https://api.codeqlick.com/v1').replace(/\/+$/, '');
  let url: URL;
  try {
    url = new URL(apiUrl);
  } catch {
    throw new SettingsError('RUNNER_API_URL is not a URL');
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && env.RUNNER_TEST_ONLY_HTTP === '1'))
    throw new SettingsError('RUNNER_API_URL must be https');
  const caddyAddress = required(env, 'RUNNER_CADDY_ADDRESS');
  const trustedProxy = required(env, 'RUNNER_TRUSTED_PROXY');
  if (!isIPv4(caddyAddress)) throw new SettingsError('RUNNER_CADDY_ADDRESS must be an IPv4');
  if (!isIPv4(trustedProxy)) throw new SettingsError('RUNNER_TRUSTED_PROXY must be an IPv4');
  const caddyPort = Number(required(env, 'RUNNER_CADDY_PORT'));
  if (!Number.isInteger(caddyPort) || caddyPort < 1 || caddyPort > 65535)
    throw new SettingsError('RUNNER_CADDY_PORT must be a port');
  const tokenFile = absolute(env, 'RUNNER_TOKEN_FILE', '/etc/codeqlick-runner/token');
  const slice = env.RUNNER_SLICE?.trim() || 'codeqlick-apps.slice';
  if (!/^[A-Za-z0-9_.-]+\.slice$/.test(slice))
    throw new SettingsError('RUNNER_SLICE is not a slice');
  const testOnly: string[] = [];
  let runtime = 'runsc';
  if (env.RUNNER_TEST_ONLY_RUNTIME !== undefined) {
    runtime = env.RUNNER_TEST_ONLY_RUNTIME.trim();
    if (!/^[A-Za-z0-9_.-]+$/.test(runtime))
      throw new SettingsError('RUNNER_TEST_ONLY_RUNTIME is invalid');
    if (runtime !== 'runsc') testOnly.push(`RUNNER_TEST_ONLY_RUNTIME=${runtime}`);
  }
  if (env.RUNNER_TEST_ONLY_HTTP === '1') testOnly.push('RUNNER_TEST_ONLY_HTTP=1');
  if (env.RUNNER_TEST_ONLY_NO_SLICE === '1') testOnly.push('RUNNER_TEST_ONLY_NO_SLICE=1');
  let syncMs = 5_000;
  if (env.RUNNER_TEST_ONLY_SYNC_MS !== undefined) {
    syncMs = Number(env.RUNNER_TEST_ONLY_SYNC_MS);
    if (!Number.isInteger(syncMs) || syncMs < 100 || syncMs > 5_000)
      throw new SettingsError('RUNNER_TEST_ONLY_SYNC_MS must be from 100 to 5000');
    if (syncMs !== 5_000) testOnly.push(`RUNNER_TEST_ONLY_SYNC_MS=${syncMs}`);
  }
  return {
    apiUrl,
    token: readToken(tokenFile),
    workDir: absolute(env, 'RUNNER_WORK_DIR', '/var/lib/codeqlick-runner'),
    stateDir: absolute(env, 'RUNNER_STATE_DIR', '/var/lib/codeqlick-runner-state'),
    caddyAddress,
    caddyPort,
    trustedProxy,
    caddyAdmin: (env.RUNNER_CADDY_ADMIN?.trim() || 'http://127.0.0.1:2019').replace(/\/+$/, ''),
    dockerSocket: absolute(env, 'RUNNER_DOCKER_SOCKET', '/var/run/docker.sock'),
    slice,
    cgroupRoot: absolute(env, 'RUNNER_CGROUP_ROOT', '/sys/fs/cgroup'),
    runtime,
    testOnly,
    skipSliceCheck: env.RUNNER_TEST_ONLY_NO_SLICE === '1',
    period: { syncMs },
  };
}

export function instancesDir(settings: Settings): string {
  return join(settings.workDir, 'instances');
}
export function tmpDir(settings: Settings): string {
  return join(settings.workDir, 'tmp');
}
