# codeqlick-runner

The program of the apps' machine (architecture 8.5, slice 2). It starts, checks, routes and stops the apps the API tells it to run, each in a throwaway container under gVisor, and reports their state. Node 24 runs the TypeScript directly, with no dependencies; it opens no port; stopping or updating it leaves the apps running.

Every 5 seconds it calls `POST /v1/cloud/runner/sync` with its state and gets back the whole list that should exist. It downloads each artifact (checking its SHA-256), unpacks it with its own strict `tar.gz` reader, creates the container through Docker's API, waits for three good answers on the health path, and only then loads the app's route into Caddy through Caddy's admin API. Without the API it goes on from the last valid list in its state folder.

## Settings

From the environment (the unit's `EnvironmentFile`); the token is read from a file and never logged.

| Variable                                    | Meaning                                                          | Default                                  |
| ------------------------------------------- | ---------------------------------------------------------------- | ---------------------------------------- |
| `RUNNER_API_URL`                            | API base, must be `https`                                        | `https://api.codeqlick.com/v1`           |
| `RUNNER_TOKEN_FILE`                         | file with the runner token (`cqr_…`), read trimmed               | `/etc/codeqlick-runner/token`            |
| `RUNNER_WORK_DIR`                           | the apps' disk: `instances/<id>` (unpacked artifacts) and `tmp/` | `/var/lib/codeqlick-runner`              |
| `RUNNER_STATE_DIR`                          | `list.json` (mode 600) and `ran-once.json`                       | `/var/lib/codeqlick-runner-state`        |
| `RUNNER_CADDY_ADDRESS`, `RUNNER_CADDY_PORT` | Caddy's one listener: the machine's own address and port         | required                                 |
| `RUNNER_TRUSTED_PROXY`                      | the host's end of the bridge, the only address Caddy trusts      | required                                 |
| `RUNNER_CADDY_ADMIN`                        | Caddy's admin API                                                | `http://127.0.0.1:2019`                  |
| `RUNNER_DOCKER_SOCKET`                      | Docker's socket                                                  | `/var/run/docker.sock`                   |
| `RUNNER_SLICE`, `RUNNER_CGROUP_ROOT`        | the group that parents every app, and where cgroups are mounted  | `codeqlick-apps.slice`, `/sys/fs/cgroup` |

The runtime is `runsc` and the runner starts no app without it. The only ways to change that are `RUNNER_TEST_ONLY_RUNTIME`, `RUNNER_TEST_ONLY_NO_SLICE`, `RUNNER_TEST_ONLY_HTTP` and `RUNNER_TEST_ONLY_SYNC_MS`: they are for tests, are logged as UNSAFE every minute and appear in the machine's `error`.

## Test

```sh
npm ci
npm run format:check && npm run typecheck && npm test   # unit tests, no Docker needed
```

Integration tests (`npm run test:integration`) use a stand-in API written in the tests, a real Caddy and real Docker. They run only with `CQ_IT=1`, and need `caddy` (or `CQ_IT_CADDY`), Docker with the runtime of `CQ_IT_RUNTIME` (default `runsc`) and, unless `CQ_IT_NO_SLICE=1`, the slice `codeqlick-apps.slice` with `MemoryMax=4G`. CI runs them with gVisor, Caddy and Docker at the playbook's versions (`.github/workflows/runner-agent.yml`). On a machine without gVisor, `CQ_IT_RUNTIME=runc CQ_IT_NO_SLICE=1` runs everything but what is specific to gVisor and to the slice.

## Processes under gVisor

The limit of processes counts the sandbox's own threads. Measured in CI with the test app: it peaks at 98 processes, and a limit of 32 never starts it. The runner accepts 64 to 1024; the API's test app asks for 256, well above what Node needs.
