import { chmod, mkdir } from 'node:fs/promises';
import { Api } from './api.ts';
import { CaddyAdmin } from './caddy.ts';
import { Docker } from './docker.ts';
import { loadSettings, SettingsError } from './settings.ts';
import { Store } from './state.ts';
import { Supervisor } from './supervisor.ts';
import { SyncLoop } from './sync.ts';
import { describeError } from './text.ts';
import { VERSION } from './version.ts';
import { Work } from './work.ts';

/**
 * The runner of Codeqlick Cloud (architecture 8.5, slice 2): starts, checks, routes and stops the
 * apps of this machine from the list the API gives it. It opens no port. Stopping it, or updating
 * it, leaves the apps running.
 */
async function main(): Promise<void> {
  let settings;
  try {
    settings = loadSettings();
  } catch (error) {
    console.error(error instanceof SettingsError ? error.message : describeError(error));
    process.exit(1);
  }
  console.log(`codeqlick-runner ${VERSION}, runtime ${settings.runtime}, slice ${settings.slice}`);
  for (const name of settings.testOnly)
    console.error(`UNSAFE TEST-ONLY SETTING ${name}: the apps are not isolated as in production`);

  await mkdir(settings.workDir, { recursive: true, mode: 0o755 });
  await chmod(settings.workDir, 0o755);
  const store = new Store(settings.stateDir);
  await store.init();
  const api = new Api(settings.apiUrl, settings.token);
  const work = new Work(settings, api);
  await work.init();
  const supervisor = new Supervisor(
    settings,
    new Docker(settings.dockerSocket),
    new CaddyAdmin(settings.caddyAdmin),
    store,
    work,
  );

  // The last valid list on disk: the apps go on from it before the API has answered once.
  const saved = await store.readList();
  if (saved.status === 'valid') {
    console.log(`holding the saved list: ${saved.list.length} instance(s)`);
    await supervisor.hold(saved.list);
  } else if (saved.status === 'corrupt') {
    console.error(
      `the saved list is not valid (${saved.reason}); nothing is deleted until a valid one arrives`,
    );
  }

  const controller = new AbortController();
  const stop = (signal: string) => {
    console.log(`${signal}: stopping the runner, the apps keep running`);
    controller.abort();
  };
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));

  await new SyncLoop(settings, api, supervisor, store).run(controller.signal);
  await supervisor.detach();
  process.exit(0);
}

main().catch((error: unknown) => {
  console.error(`the runner failed: ${describeError(error)}`);
  process.exit(1);
});
