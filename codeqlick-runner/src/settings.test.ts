import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { loadSettings, SettingsError } from './settings.ts';

let dir = '';
let tokenFile = '';
before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'cq-settings-'));
  tokenFile = join(dir, 'token');
  await writeFile(tokenFile, `cqr_${'ab'.repeat(32)}\n`);
});
after(() => rm(dir, { recursive: true, force: true }));

const base = () => ({
  RUNNER_CADDY_ADDRESS: '10.99.0.2',
  RUNNER_CADDY_PORT: '8080',
  RUNNER_TRUSTED_PROXY: '10.99.0.1',
  RUNNER_TOKEN_FILE: tokenFile,
});

describe('the settings', () => {
  it('have safe defaults: gVisor, the production API, no test switch', () => {
    const settings = loadSettings(base());
    assert.equal(settings.runtime, 'runsc');
    assert.equal(settings.apiUrl, 'https://api.codeqlick.com/v1');
    assert.equal(settings.slice, 'codeqlick-apps.slice');
    assert.equal(settings.workDir, '/var/lib/codeqlick-runner');
    assert.equal(settings.stateDir, '/var/lib/codeqlick-runner-state');
    assert.equal(settings.dockerSocket, '/var/run/docker.sock');
    assert.equal(settings.caddyAdmin, 'http://127.0.0.1:2019');
    assert.equal(settings.period.syncMs, 5000);
    assert.equal(settings.skipSliceCheck, false);
    assert.deepEqual(settings.testOnly, []);
    assert.equal(settings.token, `cqr_${'ab'.repeat(32)}`);
  });

  it('need the machine address, its port and the host end', () => {
    for (const name of ['RUNNER_CADDY_ADDRESS', 'RUNNER_CADDY_PORT', 'RUNNER_TRUSTED_PROXY']) {
      const env: Record<string, string | undefined> = base();
      delete env[name];
      assert.throws(() => loadSettings(env), new RegExp(name));
    }
  });

  it('refuse addresses and ports that are not', () => {
    assert.throws(
      () => loadSettings({ ...base(), RUNNER_CADDY_ADDRESS: '10.99.0.2/24' }),
      SettingsError,
    );
    assert.throws(
      () => loadSettings({ ...base(), RUNNER_CADDY_ADDRESS: '0.0.0.0x' }),
      SettingsError,
    );
    assert.throws(() => loadSettings({ ...base(), RUNNER_TRUSTED_PROXY: 'host' }), SettingsError);
    assert.throws(() => loadSettings({ ...base(), RUNNER_CADDY_PORT: '0' }), SettingsError);
    assert.throws(() => loadSettings({ ...base(), RUNNER_CADDY_PORT: '80.5' }), SettingsError);
  });

  it('refuse a token file that is missing or holds something that is not a token', async () => {
    assert.throws(
      () => loadSettings({ ...base(), RUNNER_TOKEN_FILE: join(dir, 'nope') }),
      /cannot be read/,
    );
    for (const text of [
      '',
      'short',
      'has space in it 1234567890',
      'line1\nline2 12345678901234567890',
    ]) {
      const file = join(dir, 'bad');
      await writeFile(file, text);
      assert.throws(
        () => loadSettings({ ...base(), RUNNER_TOKEN_FILE: file }),
        /no valid token/,
        text,
      );
    }
  });

  it('refuse a plain-HTTP API unless the test switch is explicit, and then say so', () => {
    const http = { ...base(), RUNNER_API_URL: 'http://127.0.0.1:9999/v1' };
    assert.throws(() => loadSettings(http), /must be https/);
    assert.throws(() => loadSettings({ ...http, RUNNER_TEST_ONLY_HTTP: 'true' }), /must be https/);
    assert.deepEqual(loadSettings({ ...http, RUNNER_TEST_ONLY_HTTP: '1' }).testOnly, [
      'RUNNER_TEST_ONLY_HTTP=1',
    ]);
  });

  it('refuse relative or climbing folders', () => {
    for (const value of ['relative/path', '/a/../b'])
      if (value !== '')
        assert.throws(() => loadSettings({ ...base(), RUNNER_WORK_DIR: value }), /absolute path/);
  });

  it('cannot be tricked into another runtime by mistake: only the TEST_ONLY name, and it is listed', () => {
    // The ordinary names do nothing.
    const settings = loadSettings({ ...base(), RUNNER_RUNTIME: 'runc', RUNTIME: 'runc' });
    assert.equal(settings.runtime, 'runsc');
    const unsafe = loadSettings({ ...base(), RUNNER_TEST_ONLY_RUNTIME: 'runc' });
    assert.equal(unsafe.runtime, 'runc');
    assert.deepEqual(unsafe.testOnly, ['RUNNER_TEST_ONLY_RUNTIME=runc']);
    assert.throws(
      () => loadSettings({ ...base(), RUNNER_TEST_ONLY_RUNTIME: 'a b' }),
      SettingsError,
    );
    // Saying runsc explicitly is not a test setting.
    assert.deepEqual(loadSettings({ ...base(), RUNNER_TEST_ONLY_RUNTIME: 'runsc' }).testOnly, []);
  });

  it('list the slice check and a faster sync as test-only too', () => {
    const settings = loadSettings({
      ...base(),
      RUNNER_TEST_ONLY_NO_SLICE: '1',
      RUNNER_TEST_ONLY_SYNC_MS: '500',
    });
    assert.equal(settings.skipSliceCheck, true);
    assert.equal(settings.period.syncMs, 500);
    assert.deepEqual(settings.testOnly.sort(), [
      'RUNNER_TEST_ONLY_NO_SLICE=1',
      'RUNNER_TEST_ONLY_SYNC_MS=500',
    ]);
    assert.throws(() => loadSettings({ ...base(), RUNNER_TEST_ONLY_SYNC_MS: '10' }), SettingsError);
    assert.throws(
      () => loadSettings({ ...base(), RUNNER_TEST_ONLY_SYNC_MS: '9000' }),
      SettingsError,
    );
  });

  it('refuse a slice name that is not one', () => {
    assert.throws(() => loadSettings({ ...base(), RUNNER_SLICE: '../x.slice' }), SettingsError);
    assert.throws(() => loadSettings({ ...base(), RUNNER_SLICE: 'apps' }), SettingsError);
  });
});
