# @codeqlick/cli

Deploy static sites with [Codeqlick](https://codeqlick.com) from your terminal or CI.

```sh
npx @codeqlick/cli login            # approve it in the browser
npx @codeqlick/cli init             # link this folder to a project (codeqlick.json)
npx @codeqlick/cli deploy dist --prod
```

Every deployment gets its own address (`https://<project>--<id>.codeqlick.app`); `--prod` also
publishes it at `https://<project>.codeqlick.app` and on your domains. `codeqlick rollback` goes
back in a second. A deployment is named by its id or short id (see `deployments`); `files`,
`diff` and `unlock` take `--json` to print the API's answer.

Going back to an older deployment (`rollback`, or `promote` of an older one) **locks**
production: builds from Git still run, but deploy as previews, so the bug you rolled back can't
return with the next push. `deploy --prod`, promoting a newer deployment or `codeqlick unlock`
(team admins) lifts the lock.

| Command                                     | What it does                                                            |
| ------------------------------------------- | ----------------------------------------------------------------------- |
| `login [--token <cqk_…>]`                   | Sign in through the browser, or save a token                            |
| `logout` / `whoami`                         | Forget the token / your account and teams                               |
| `init`                                      | Link the folder to a project                                            |
| `deploy [folder] [--prod] [-m <text>]`      | Upload the folder as a new deployment                                   |
| `deployments` / `promote <id>` / `rollback` | List, publish an earlier one, go back                                   |
| `unlock`                                    | Let production builds go live again after a rollback                    |
| `files <id>` / `diff <id> [other]`          | A deployment's files / compare it with production or another deployment |
| `download [id] [-o <file>] [--force]`       | Save a deployment's files as a `tar.gz`                                 |
| `domains [add\|check\|rm <domain>]`         | The project's own domains                                               |
| `monitors [pause\|resume <id\|name>]`       | The team's monitors, or pause and resume one (`--team`)                 |
| `open`                                      | Open the published site                                                 |

`download` saves the production deployment (or the one you name, by its short id) as
`<project>-<id>.tar.gz` in the current folder; unpack it with `tar -xzf`. It never overwrites a
file unless you pass `--force`, and a cut download leaves nothing behind. A team can download 10
deployments an hour.

Builds from Git (connect GitHub once in the console's Git tab):

| Command                                                                 | What it does                                                                    |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `git` / `git connect <owner/repo>` / `git disconnect`                   | The repository and build settings                                               |
| `env` / `env add <KEY> [value]` / `env rm <KEY> [--branch]`             | Variables (without a value: stdin or hidden prompt)                             |
| `env import <file> [--production] [--preview] [--overwrite]`            | Add a `.env` file's variables, all or nothing                                   |
| `hooks` / `hooks add <name> [--branch]` / `hooks rm <id or name>`       | Deploy hooks: a secret URL a CMS calls to rebuild a branch                      |
| `builds` / `builds start [--branch] [--no-cache]` / `builds cancel <n>` | List, build now and follow (`--no-cache`: without the dependency cache), cancel |
| `logs [number] [-o <file>] [--force]`                                   | A build's log, followed while it runs (`-o`: save the whole log to a file)      |

`env add <KEY> --branch <name>` saves a variable only for previews of that Git branch (it implies
`--preview`): there it replaces the variable with the same name for every preview, and production
never gets it. `env rm <KEY> --branch <name>` deletes that one; `env` shows each variable's branch.
`env import` has no `--branch`: it saves variables for every build of the targets chosen.

`env import` reads dotenv syntax (`KEY=value`, `export `, quotes, `#` comments) and saves nothing
when a line is wrong, printing each line's problem; names that already exist are skipped unless
`--overwrite`. Values are never printed. `-` as the file reads it from standard input
(`some-secret-tool export | codeqlick env import -`).

`hooks add` prints the hook's URL once: paste it in the CMS's webhook (a `POST`, no body needed). Builds a hook queued show as `<branch> (hook <name>)` in `builds`.

With `git connect`'s default install and build commands (`npm ci`, `npm run build`), each build picks npm, pnpm or Yarn from the repository's lockfile; a `--install` or `--build` you set is used as it is.

`git connect` reads the repository (its `package.json`, `.nvmrc` or `.node-version`) and suggests
the build command, output folder and Node version for the framework it finds (Astro, Docusaurus,
Gatsby, Next.js, Nuxt, SvelteKit, Eleventy, Create React App, Vite). It prints what it found and
any notes, and uses the suggestion for each of `--build`, `--output` and `--node` you don't give.
A project already connected to that repository keeps its saved settings instead.

`logs --out` writes the whole kept log (at most 1 MB) instead of following it and, like `download`,
never overwrites a file unless you pass `--force`.

`builds start` and `logs` exit with 1 when the build fails, so CI can wait on a build.

Analytics and the key-value store:

| Command                                        | What it does                                        |
| ---------------------------------------------- | --------------------------------------------------- |
| `analytics [--period 24h\|7d\|30d\|90d\|365d]` | Visitors, page views, top pages, sources and events |
| `kv [ls] [prefix]`                             | The project's keys                                  |
| `kv get <key>` / `kv rm <key>`                 | Read or delete a key                                |
| `kv set <key> <value> [--ttl <s>]`             | Save JSON (or text); `-` reads standard input       |
| `kv incr <key> [--by <n>]`                     | Add to a counter atomically                         |

Password protection (to show work in progress to a client without making it public):

| Command                              | What it does                                |
| ------------------------------------ | ------------------------------------------- |
| `protect`                            | Which addresses ask visitors for a password |
| `protect previews [--days 1\|7\|30]` | Ask for it on every deployment's address    |
| `protect all [--days 1\|7\|30]`      | Also on production and your domains         |
| `protect off`                        | Every address is public again               |
| `protect bypass`                     | Make (or replace) the bypass token          |
| `protect bypass --revoke`            | Remove the bypass token                     |

The password is asked twice without echo, or read from standard input when it isn't a terminal
(`echo "$PASSWORD" | codeqlick protect previews`); an empty answer keeps the current one, to
change only the mode or the days. `--days` is how long access lasts once it's entered. While a
printed address asks for the password, `deploy` and `builds` say so on standard error.

The bypass token lets automation (end-to-end tests in CI, link checkers, `curl`) reach protected
addresses without the password: send it in the `X-Codeqlick-Bypass` header. `protect bypass`
prints only the token on standard output, once, and everything else on standard error, so it pipes
into a CI secret (`codeqlick protect bypass | gh secret set CQ_BYPASS`). Making a new one replaces
the old, which stops working at once. `protect` shows whether one is set; `--json` prints the API's
answer (`{ token, prefix, createdAt }`, or `{}` with `--revoke`).

Databases (PostgreSQL) and storage (S3-compatible buckets):

| Command                                                     | What it does                                                      |
| ----------------------------------------------------------- | ----------------------------------------------------------------- |
| `db` / `db create <name>`                                   | The project's databases / make one (its URL is shown once)        |
| `db url <name>`                                             | Reset the password and print the new URL                          |
| `db rm <name>`                                              | Delete it and all its data                                        |
| `db psql <name> [--reset]`                                  | Open your local `psql` on it                                      |
| `buckets` / `buckets create <name>` / `buckets rm <bucket>` | The project's buckets / make one / delete an empty one            |
| `buckets keys <bucket>`                                     | Its access keys                                                   |
| `buckets key create <bucket> [--name <name>] [--write]`     | Make a key (read-only unless `--write`); the secret is shown once |
| `buckets key rm <bucket> <key>`                             | Delete a key (its id, access key id or name)                      |
| `buckets public <bucket> on\|off`                           | Let anyone read its files, or make it private again               |
| `buckets cors <bucket> [set <origin...> \| clear]`          | Show, replace or remove its CORS rule                             |

A database or bucket is named by its id or its exact name. `db url`, `db rm`, `db psql --reset`,
`buckets rm`, `buckets key rm` and `buckets public … on` ask `[y/N]` first; `--yes` (`-y`) skips
the question, and without a terminal (CI) they refuse unless you pass it. The password of a
database isn't kept, so `db url` resets it. `db psql` needs `psql` in your `PATH`: it passes the
URL without the password, so `psql` asks for it, or with `--reset` hands the new password through
the `PGPASSWORD` environment variable, never on the command line.

`buckets cors <bucket> set` takes up to 10 origins (`*` or `https://host[:port]`) and
`--methods GET,HEAD,PUT,POST,DELETE`, `--headers a,b` and `--max-age <seconds>`; what you leave
out takes the defaults (`GET,HEAD`, every header, 3600 s). Every command takes `--json` to print
the API's answer.

Client projects of the Codeqlick studio (from the project's repository or its CI):

| Command                                              | What it does                                                          |
| ---------------------------------------------------- | --------------------------------------------------------------------- |
| `client brief [--json]`                              | The client's brief as Markdown (`--json`: the API's answer)           |
| `client draft "<title>" [since-ref]`                 | Send the commits since a ref as a draft update, for the team's review |
| `client tasks [list \| all]`                         | The open tasks (the default), or every one                            |
| `client tasks show <id>`                             | One task with its details, as JSON                                    |
| `client tasks start <id>` / `client tasks done <id>` | Change a task's status; `done` resolves the request it came from      |
| `client tasks add "<title>" ["<details>"]`           | Add a task                                                            |

They need no sign-in, only the project's release key (Admin → project) in
`CODEQLICK_RELEASE_KEY`. The key is never an argument, and the signed-in session is never used.

`client draft` writes one line per commit subject, without merges or Conventional Commit prefixes,
from the latest tag unless you give a ref (a branch, tag or commit). `CODEQLICK_VERSION` with
`CODEQLICK_ENVIRONMENT` (`STAGING` or `PRODUCTION`) makes it a release, `CODEQLICK_URL` says where
to try it, and `DRY_RUN=1` prints the JSON instead of sending it. Put `--` before a title that
starts with a dash. `CODEQLICK_API` changes the API's address for these commands
(`CODEQLICK_API_URL` works too).

Redirects, rewrites and headers go in the same `codeqlick.json` as the project link:

```json
{
  "$schema": "https://api.codeqlick.com/v1/cloud/schema/codeqlick.json",
  "cleanUrls": true,
  "trailingSlash": false,
  "redirects": [{ "source": "/old/:slug", "destination": "/blog/:slug", "status": 301 }],
  "rewrites": [{ "source": "/app/*", "destination": "/app/index.html" }],
  "headers": [{ "source": "/*", "headers": { "Cache-Control": "public, max-age=300" } }]
}
```

`deploy` sends the `codeqlick.json` of the folder you run it in (not the deployed folder's), and
prints the API's problems one per line with their path if the file is refused. `codeqlick config
check` validates it against your team's plan without deploying (`--json` prints the API's
answer; exit 1 when there are problems). `init` only sets `team`, `project` and `dir`: every
other key stays as it was, and a file that isn't valid JSON is never overwritten.

`deploy --url-only` prints only the new deployment's URL, to chain it with `audit`:

```yaml
- run: |
    url=$(npx @codeqlick/cli deploy dist --url-only)
    npx @codeqlick/cli audit "$url" --min-score 80
  env:
    CODEQLICK_TOKEN: ${{ secrets.CODEQLICK_TOKEN }}
```

In CI, set `CODEQLICK_TOKEN` (a token from the console) and keep `codeqlick.json` in the
repository, or pass `--team` and `--project` (`CODEQLICK_TEAM`, `CODEQLICK_PROJECT`).

No dependencies; Node 20 or later. Full docs: https://codeqlick.com/en/docs

## Changes

- **0.8.0**: `codeqlick client brief`, `client draft` and `client tasks`, for the repositories of the
  studio's client projects.
- **0.7.0**: the platform is just Codeqlick, at `codeqlick.com`. The console and documentation links the
  CLI prints go there; `cloud.codeqlick.com` is going away, so update to keep them working. The
  sign-in link comes from the API, so signing in works with any version. The command, the package
  and the API are unchanged.

## Development

```sh
npm ci
npm test            # node --test on the TypeScript sources (Node 24)
npm run build       # dist/, what is published
CODEQLICK_API_URL=http://localhost:4000/v1 node dist/cli.js whoami
```

Releasing: bump `version` in `package.json` and `src/version.ts` (a test checks they match), merge, then push a tag `cli-v<version>` (`git tag cli-v0.1.1 && git push origin
cli-v0.1.1`). The workflow `CLI publish` publishes it with npm's Trusted Publishing (no token or
2FA code; configured on npmjs.com for `.github/workflows/cli-publish.yml`).
