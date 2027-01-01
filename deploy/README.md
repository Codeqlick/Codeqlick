# Deploying Codeqlick

Production runs on the OVH VPS under `/srv/codeqlick` with Docker Compose. The host's Nginx
terminates TLS (Let's Encrypt) and proxies to the containers, which only listen on `127.0.0.1`:

| Public host | Proxies to | Container |
|---|---|---|
| `codeqlick.com` (`www` redirects to it) | `127.0.0.1:3010` | `web` (Next.js) |
| `api.codeqlick.com` | `127.0.0.1:4010` | `api` (NestJS) |

PostgreSQL (`db`) is reachable only from inside the Compose network. The other projects on the
server (`/srv/domfeliu`, `/srv/circlesfera`) are independent: don't touch their folders, containers
or Nginx sites.

## Requirements

- DNS `A`/`AAAA` records for `codeqlick.com`, `www.codeqlick.com` and `api.codeqlick.com` pointing at the VPS.
- Docker with the Compose plugin, Nginx and Certbot (`python3-certbot-nginx`) on the host.
- SMTP credentials for outgoing email.

## First deployment

```bash
sudo mkdir -p /srv/codeqlick && sudo chown "$USER" /srv/codeqlick
git clone https://github.com/Codeqlick/Codeqlick.git /srv/codeqlick
cd /srv/codeqlick

cp deploy/.env.example .env
chmod 600 .env
nano .env            # POSTGRES_PASSWORD, JWT_ACCESS_SECRET, SMTP_* (see the comments in the file)

docker compose -f docker-compose.prod.yml up -d --build
docker compose -f docker-compose.prod.yml ps      # db, api and web should be "healthy"
```

The `api` container applies pending database migrations every time it starts.

Check which loopback ports are free before starting (`ss -ltnp | grep -E ':(3010|4010)\b'`). If
another project uses them, change `WEB_PORT` / `API_PORT` in `.env` and the matching `proxy_pass`
lines in `deploy/nginx/*.conf`.

### Create the first admin

```bash
docker compose -f docker-compose.prod.yml exec \
  -e SEED_ADMIN_EMAIL=you@codeqlick.com \
  -e SEED_ADMIN_NAME='Your Name' \
  -e SEED_ADMIN_PASSWORD='at-least-12-characters' \
  api node node_modules/prisma/build/index.js db seed
```

Running it again with the same email resets that account's name and password. Create the rest of
the accounts from the admin panel (`/en/admin/users`).

### Nginx and TLS

```bash
sudo cp deploy/nginx/codeqlick.com.conf     /etc/nginx/sites-available/
sudo cp deploy/nginx/api.codeqlick.com.conf /etc/nginx/sites-available/
sudo ln -s /etc/nginx/sites-available/codeqlick.com.conf     /etc/nginx/sites-enabled/
sudo ln -s /etc/nginx/sites-available/api.codeqlick.com.conf /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx

sudo certbot --nginx -d codeqlick.com -d www.codeqlick.com -d api.codeqlick.com
```

The site files are HTTP-only on purpose: Certbot adds the HTTPS listeners, the certificates and
the HTTP → HTTPS redirect, and renews them automatically. Both files send `X-Real-IP` and
`X-Forwarded-For`; the API's rate limits (login, contact form) depend on them.

Then check https://codeqlick.com, https://codeqlick.com/en/login and
https://api.codeqlick.com/v1/health.

### Meetings and coturn

Meetings' calls (architecture 4.8) relay through **coturn**, a STUN/TURN server run by the stack
itself. Until it is set up it stays off (it is in the `turn` Compose profile), so releases work
without `TURN_SECRET`. **One command**, safe to run again:

```bash
cd /srv/codeqlick && git pull --ff-only && ./deploy/setup-coturn.sh
```

It fills in `.env` (a new `TURN_SECRET`, `TURN_URLS` on `meetings.codeqlick.com`,
`COMPOSE_PROFILES=turn`), opens the ports in ufw (`3478/tcp`, `3478/udp` and the relay range
`49160-49400/udp`; open them in the OVH firewall too if it is on), releases and checks that coturn
runs. `SITES_SERVER_IP` must be set: coturn announces it. It asks for sudo.

The profile was called `videochat` while the video chat existed: `deploy/deploy.sh` renames it in
`.env` on its own, so an existing coturn keeps running.

**coturn keeps no log**, because the privacy policy says so: its messages carry callers' IP
addresses and account ids. `docker compose logs coturn` shows
nothing on purpose (Docker says that it can't read this log). To look into a
problem, watch it live and don't save the output (calls through the relay drop while it restarts):

```bash
docker compose -f docker-compose.prod.yml stop coturn
docker compose -f docker-compose.prod.yml run --rm coturn        # Ctrl+C to stop
docker compose -f docker-compose.prod.yml up -d coturn
```

### Ports shared with the other projects on the VPS

The VPS also runs Neoqlick and CircleSfera (their own folders in `/srv`; never touch them). Ports
published on the host belong to one project each, and services with `network_mode: host` (coturn)
take theirs on every interface: a port already taken makes the second service start without it,
still shown as `Up`. Check this table before giving a service a port, and update it when one
changes (the other projects' ports are as their repositories set them on 2026-12-03).

| Project | Port | What |
|---|---|---|
| All | `80`, `443` | the host's Nginx, shared: each project adds its own sites |
| Codeqlick | `5432/tcp` | `cloud-pg`, Cloud's databases (public on purpose, decision 47) |
| Codeqlick | `3478/tcp+udp`, `49160-49400/udp` | `coturn` for Meetings: listening port, relay range |
| Codeqlick | `127.0.0.1`: `3010`, `4010`, `3020`, `3900`, `3902` | web, API, Umami, Garage S3 and website (behind Nginx) |
| Codeqlick staging | `127.0.0.1`: `3011`, `4011`, `8026` | web, API, Mailpit |
| Neoqlick | `3479/tcp+udp`, `49500-50499/udp` | its coturn: listening port, relay range |
| Neoqlick | `5349/tcp` | TURN over TLS (in progress there): Codeqlick needs another port if it ever turns TLS on |
| CircleSfera | `7881/tcp`, `7882/udp` | LiveKit media |

To see what really holds a port: `sudo ss -lntupH | grep -E ':<port>\b'` (the process and its pid;
`docker inspect -f '{{.State.Pid}}' <container>` tells whose it is).

### Meetings (meetings.codeqlick.com)

Video meetings by link (architecture 4.8 and 6.3), served by the same web and API containers.
Calls use coturn, so it is set up first (above). `meetings` is in `WEBAPPS`, so its subdomain is
published like every app's (next section); `MEETINGS_URL` is optional (default
`https://meetings.codeqlick.com`). To check it, open https://meetings.codeqlick.com, sign in,
create a room and open its link on another device (one on mobile data checks TURN).

### Web app subdomains

Codeqlick's own web apps (the API's `WEBAPPS`, in `codeqlick-backend/src/common/webapps.ts`)
each live on `<app>.codeqlick.com`. To add one: put the app in `WEBAPPS`, merge, wait for the
release and, as a user with sudo, run the playbook ("DNS records and Nginx sites from a playbook"):

```bash
cd /srv/codeqlick && sudo sh deploy/production/run.sh
```

It creates the DNS `A` record through OVH's API (never changing one that points elsewhere), writes
the Nginx site (pages to the web, `/ws` to the API's `/v1/<app>/ws`) and gets the certificate once
the name resolves; if it says the certificate waits, run it again a few minutes later. Every
release says which subdomains aren't published yet. An app that needs its own settings (keys,
secrets) still gets them in `.env`.

**Menu (menu.codeqlick.com, architecture 4.20):** its only setting is the optional `MENU_URL`
(default `https://menu.codeqlick.com`; no secret). Check it with the header loop under
"Security headers"; the menu's pages are `https://menu.codeqlick.com/<slug>`.

### Account and status sites (decisions 108 and 151)

`account.codeqlick.com` is where people sign in, sign up and change their account; every other host
gets its session from it by single sign-on (architecture 4.3 and 6.5). `status.codeqlick.com` is the
public status page of the Codeqlick team (architecture 4.13 "Platform status page" and 6.5.1). Both
are published by the playbook like the apps' subdomains (DNS record, an Nginx site that sends every
address to the website, without the apps' `/ws`, and the certificate). An existing DNS record or
Nginx site is never changed.

No variable is needed: the API's `ACCOUNT_URL` defaults to `SITE_URL` with `account.`, the website
derives both hosts from the request's host, and the status page is the team whose id is
`CLOUD_PLATFORM_TEAM_ID` (already in `.env`, see "Custom domains"). Only production publishes them:
staging has no account host and sets `ACCOUNT_SSO=false` for its website.

Until the status page has content it answers `404`. In the Codeqlick team's console on
https://codeqlick.com/en/console (no code, once):

1. Create the monitors: `https://codeqlick.com` (Website), `https://api.codeqlick.com/v1/health`
   (API), `https://codeqlick.com/en/console` (Cloud console, which redirects to sign-in), `https://account.codeqlick.com`
   (Account), `https://meetings.codeqlick.com` (Meetings), `https://menu.codeqlick.com` (Menu),
   `https://docs.codeqlick.com` (Documentation) and one address of a project served by Cloud's
   hosting (Cloud hosting).
2. In the team's status page: add them in that order with those public names, set the title and
   intro, enable the page and, if wanted, email subscriptions.
3. Check https://status.codeqlick.com/en and /es.

### What is left of the 18+ apps (architecture 4.7, decisions 138-140)

The 18+ apps left Codeqlick for their own project. Their old hosts (`cruising.`, `swipe.` and
`videochat.codeqlick.com`) were closed on 2026-12-29: no DNS record, and Nginx answers `410 Gone`
if asked by name. Nginx's `*.neoqlick.com` sites belong to the other project and are not touched
here. What may still be on the server, for the owner to remove by hand:

- **Data volumes**, once Neoqlick's own project is running (this deletes the old files for good):

  ```bash
  docker volume ls | grep -E 'swipe-data|cruising-data'
  docker volume rm codeqlick-prod_swipe-data codeqlick-prod_cruising-data
  ```

- **Settings nothing reads any more** in `/srv/codeqlick/.env`: `ADULT_BAN_HASH_KEY`,
  `VIDEOCHAT_*`, `VAPID_*`, every `*_NEOQLICK` and `NEOQLICK_*` variable; and the GitHub Actions
  secrets `TURNSTILE_SITE_KEY_NEOQLICK` and `TURNSTILE_SECRET_KEY_NEOQLICK`.
- **The hosts' certificates**, which can't be renewed without DNS:
  `sudo certbot certificates` lists them. Their Nginx sites use them, so remove those sites first.

## Updating

```bash
cd /srv/codeqlick
./deploy/deploy.sh
```

The script pulls `main`, pulls the release's images, restarts the stack and waits until every
service is healthy and the site and the API answer. If they don't, it starts the stack once more
(Docker can fail to replace a container, which leaves `api` and `web` stopped) and checks again. It
exits with an error, printing the container status and the last logs, when the release still isn't
serving. Expect a few seconds of downtime while `api` and `web` restart. `./deploy/deploy.sh --no-pull`
releases the current checkout without fetching `main` (also what restarts the website after a change
in `.env`).

### How a release works: images from GitHub

The images of `api`, `web` and `site-builder` are **built by GitHub Actions**, not on the server:
the **Images** workflow (`.github/workflows/images.yml`) builds them on every push to `main` that changes what goes into them (`codeqlick-backend`, `codeqlick-frontend`, `codeqlick-sites` or the workflow; the list is `deploy/image-paths`),
starts each one (the API against a throwaway PostgreSQL, the website with a made-up owner in its
environment) and, only when all three pass, publishes them to GitHub's registry as
`ghcr.io/codeqlick/codeqlick-api`, `-web` and `-site-builder`, tagged with the **full commit that last changed them** (not the pushed one: a docs-only or `deploy/`-only commit keeps the tag, so its release recreates no container).
Pull requests that touch what goes into an image build and test them too, but never publish. The
Deploy workflow waits for Images, so a release never starts before its images exist, and a failed
image build blocks it.

`deploy.sh` finds that commit in the checkout's history (`git log -1 -- <deploy/image-paths>`), runs
`docker compose pull` for the three services and starts them. **If they can't be pulled** (not published yet, registry down, a package
still private) it says so and **builds them on the server from the same checkout, as before**: the
registry being down doesn't stop a release whose checks passed, nor one run by hand. The same happens when the checkout has no usable history (a
shallow clone, or no commit found for `deploy/image-paths`: it says so and tags `local`) and when it
has local changes (the published images don't have them; the tag is then `local`). If those changes
are in a file that `main` changed too, the release stops and leaves them as they are.

The images hold **no personal data and no secret**: the website reads the legal pages' owner
(`LEGAL_OWNER_*`) and the tracker (`UMAMI_*`) from the container's environment when it starts, and
nothing is passed to a build. Settings stay in `/srv/codeqlick/.env`.

**The tag stays in `.env`.** Once a release serves, `deploy.sh` writes `RELEASE_TAG=<commit>` to
`/srv/codeqlick/.env` (one line, nothing else in the file changes), so that every later
`docker compose -f docker-compose.prod.yml …` in that folder (the monitor, the backup, the coturn
and cloud setups, `exec api …` from this guide, `up -d` by hand) uses the images that are
serving, not whatever `latest` would be. It is written only after a release serves, so:

- *Before a release*, a hand `up -d` starts the images of the last good release.
- *During one*, the release's own commands carry the new tag; anything else you run still sees the
  old one.
- *After a failed release* the tag is still the last good one: a hand `up -d` goes back to those
  images (the checkout and the compose file are the new ones; the new release's containers, which
  were not healthy, are replaced). The failed release isn't kept.
- Without any `RELEASE_TAG` (a new server, before the first release) Compose uses `local`, and
  builds the images on the server if there are none by that name.

Never edit that line by hand: run `deploy.sh --tag` (below).

### Going back to an earlier release

```bash
cd /srv/codeqlick
docker image ls ghcr.io/codeqlick/codeqlick-api      # the releases whose images are still here
./deploy/deploy.sh --tag <the full 40-character commit>
```

`deploy.sh` ends by printing the exact command for the previous release. It starts the three images
of that release (pulling them from the registry if they aren't here) and verifies the site, then
writes the tag. **Database migrations are not undone**: if the release you leave applied one, the
older API may not work with the newer schema; restore a backup (see "Backups") in that case. Only
the images go back: the checkout, the compose file and the scripts stay as they are. The next
normal release moves forward again.

Going back **doesn't help after a failed migration** until it is resolved: Prisma refuses to start
while a migration is recorded as failed (error P3009). Look at the API's log, fix or undo what the
migration left half done, then `docker compose -f docker-compose.prod.yml run --rm --no-deps api node
node_modules/prisma/build/index.js migrate resolve --rolled-back <migration name>` (or
`--applied`), and only then go back or release again. The very first release after this change has
no earlier images to go back to (nothing was published before it): going back needs a release of
this scheme before it. `--tag` with a commit that changed no image uses the last image commit before
it.

The server keeps the images of the release that serves and of the one before it; the others are
removed after each release (`docker image ls` shows what is left). To go back further, `--tag`
pulls an older release's images from the registry, which keeps every release.

### One-time steps for the images (owner)

1. **Make each package public.** The first push of each image creates its package on GitHub as
   *private*, and the server pulls without signing in. After the first run of Images on `main`:
   github.com/orgs/Codeqlick/packages → `codeqlick-api`, `codeqlick-web` and `codeqlick-site-builder`
   → *Package settings* → *Change visibility* → *Public*. **Until then every release still works**:
   `deploy.sh` can't pull, says so and builds on the server as before.
2. **The first release after this change** still runs the `deploy.sh` that was on the server when
   it started (it pulls `main` while running), so that one builds on the server, as before, and
   tags what it builds `local`. From the next release the server pulls.
3. **Free the old images** once a release has pulled (they are no longer used, and keep the disk
   full): `docker image rm codeqlick-prod-api codeqlick-prod-web codeqlick-prod-site-builder`
   (errors about images that don't exist can be ignored).

### Automatic deploys

Merging to `main` releases on its own. When a CI run finishes, `.github/workflows/deploy.yml` asks
`deploy/gate.sh` about the **newest commit of `main` that has CI runs**: for each workflow (Backend,
Frontend, E2E, Sites, Security, Images) its latest run among the commits up to that one must be green
(a workflow that didn't run on the newest commit, because its paths didn't change, counts with its run
on an earlier one, so a failed image build on one commit is never forgotten by the next, compose-only
one). A run still going means "wait": its end triggers Deploy again, which judges the newest commit
again, so nothing is left behind. A failed run, or one cancelled by hand with no newer run, blocks the
release (Deploy turns red, or shows as skipped when that run was the last to finish). The release is **exactly the commit the gate judged**: the workflow
connects as the deploy user and sends `deploy <commit>`; `deploy/ci-deploy.sh` checks it (40 hex
characters), takes a lock (one release at a time) and runs `deploy/deploy.sh --commit <commit>`, which
refuses a commit that isn't in `main`, never goes past it, and if the server is already past it says
so and changes nothing (with an error when the images that serve aren't the checkout's: a later
release failed, or someone went back to an earlier one with `--tag`). Then the workflow checks the public site and API.

Docs-only and `deploy/`-script-only commits trigger no CI and no release; a change to a compose file, a
Dockerfile or a workflow runs Security and is released (the images are pulled by the tag of the last
image commit, and `up -d` recreates only what the compose file changed). To release by hand:
Actions → Deploy → Run workflow (it sends the commit the branch points to; no gate), or
`./deploy/deploy.sh` on the server. A run by hand for a commit pulls the images of the last image
commit; **if those were never published** (their image build failed) the server builds them, which is
also the way out when publishing is broken: the gate blocks the automatic release, a run by hand
doesn't.

Every pull request also runs the **Scripts** workflow (`.github/workflows/scripts.yml`, job `Shell scripts`): `sh -n` or `bash -n` on every shell script by its shebang, then ShellCheck at a pinned version (severity `info`). It is a required check but not part of the release's gate. A new script is covered with no change; an exception is only an inline `# shellcheck disable=SCxxxx` with its reason in the line above.

Two merges in a row: CI on `main` cancels the older commit's runs when the newer push starts the
same workflows. The gate then judges the newer commit (which includes the older one's changes) and
its latest runs; a run cancelled by hand with no newer run blocks the release, and a run that failed
or timed out blocks every later release until that same workflow passes: re-run it, or merge a fix
that runs it again (newer commits that don't run it don't unblock it).

How it is wired:

- A dedicated SSH key (comment `github-actions-deploy@codeqlick`). Its public half is in
  `~cqadmin/.ssh/authorized_keys`, pinned to the release:
  `command="/srv/codeqlick/deploy/ci-deploy.sh",no-port-forwarding,no-X11-forwarding,no-agent-forwarding,no-pty`.
  Whatever command the client sends, that key can only run what `ci-deploy.sh` offers: a release
  or staging. Anything else is refused.
- GitHub secrets: `DEPLOY_SSH_KEY` (the private key), `DEPLOY_KNOWN_HOSTS` (the server's host keys,
  from `ssh-keyscan`) and `DEPLOY_TARGET` (`cqadmin@<server>`).
- To revoke it, delete that line from `authorized_keys`. To rotate it, generate a new key and
  replace both the line and the `DEPLOY_SSH_KEY` secret.
- Settings from GitHub: the workflow also sends the Actions secrets `TURNSTILE_SITE_KEY` and
  `TURNSTILE_SECRET_KEY` and the Actions variables `STRIPE_MAINTENANCE_PRICE_ID` and
  `STRIPE_MENU_PRICE_ID` (ids, not secrets) on the release's standard input, and `deploy/ci-deploy.sh` writes them to
  `.env` (only those names, only plain values, empty ones ignored) before releasing, once it holds
  the release lock, so the write never races a rotation of cloud-pg's password. Changing them in
  GitHub and running the workflow is enough; nothing is typed on the server. An empty value changes
  nothing. To take a plan off sale, delete its Actions variable first (the next release would write
  it back), then empty the line in `.env` and run `./deploy/deploy.sh --no-pull`; or archive its
  price in Stripe, which can take an hour to show (the API caches the price).
  A name new to `ci-deploy.sh` is written from the second release on: the first one still runs the
  version already on the server.

### Turnstile (anti-bot on sign-up and sign-in)

Cloudflare Turnstile is free and needs no Cloudflare DNS (architecture 4.3, decision 28):

1. In the Cloudflare dashboard → Turnstile → Add widget: name `Codeqlick`, hostname
   `codeqlick.com` (it covers the web apps' subdomains), mode Managed.
2. In GitHub → Settings → Secrets and variables → Actions, add `TURNSTILE_SITE_KEY` (the site
   key) and `TURNSTILE_SECRET_KEY` (the secret key).
3. Run Actions → Deploy → Run workflow. The release writes both to `.env`; `/login` and
   `/register` show the widget and the API checks every token.

To turn it off, delete the two secrets first (the next release would write them back), then empty
both lines of `.env` (as the deploy user) and release with `./deploy/deploy.sh --no-pull`.

## Operations

```bash
docker compose -f docker-compose.prod.yml logs -f --tail 100 api web   # logs
docker compose -f docker-compose.prod.yml restart web                  # restart one service
docker compose -f docker-compose.prod.yml down                         # stop (data is kept)
```

Each container is named after its service, without Compose's replica number:
`codeqlick-prod-<service>` (`codeqlick-prod-api`, `codeqlick-prod-cloud-pg`, …), and
`codeqlick-staging-<service>` on staging. A fixed name means one container per service: none is
scaled. Volumes and networks keep Compose's names (`codeqlick-prod_db-data`).

### Backups

The database lives in the `codeqlick-prod_db-data` Docker volume. The `backup` service dumps it to
`/srv/codeqlick/backups` when it starts and then once a day, and deletes dumps older than 14 days
(`BACKUP_*` settings in `.env`). Before the first start, create the folder and tell the service
who owns it:

```bash
mkdir -m 700 backups
echo "BACKUP_USER=$(id -u):$(id -g)" >> .env
```

```bash
docker compose -f docker-compose.prod.yml ps backup         # "healthy" = a dump from the last two days exists
docker compose -f docker-compose.prod.yml logs backup       # one line per dump
docker compose -f docker-compose.prod.yml restart backup    # take a dump now
```

These dumps sit on the same disk as the database, so they protect against a bad migration or a
deleted row, not against losing the server. Copy them somewhere else regularly, for example from
your own machine:

```bash
rsync -a --exclude 'uploads/menus/' --exclude 'uploads-deleted/' \
  cqadmin@<server>:/srv/codeqlick/backups/ ~/codeqlick-backups/ &&
  find ~/codeqlick-backups -maxdepth 1 -name 'codeqlick-*.dump' -mtime +14 -delete &&
  rsync -a --delete cqadmin@<server>:/srv/codeqlick/backups/uploads/menus/ \
    ~/codeqlick-backups/uploads/menus/
```

Run it once a day (cron, for example): your copy has to keep the privacy policy's limits too: dumps older than 16 days go (only after a
successful copy, so losing the server deletes nothing), and menu photos follow the server's, so a
deleted one leaves your copy as well. The price: a server that lost its uploads takes the menu photos
of your copy with it, so check the server before copying after an incident.

Restore a dump (it replaces the current data):

```bash
docker compose -f docker-compose.prod.yml stop api web
docker compose -f docker-compose.prod.yml exec backup \
  pg_restore --clean --if-exists --no-owner -d codeqlick /backups/codeqlick-<timestamp>.dump
docker compose -f docker-compose.prod.yml start api web
```

Images and project files uploaded from the admin panel live in the `codeqlick-prod_uploads-data`
volume (project files in its `project-files/` folder). The same service copies new ones to
`backups/uploads/` on every run. A file deleted from the admin panel stays there. Menu photos and
logos don't: once one is deleted on the site, the next run moves it to
`backups/uploads-deleted/menus/` and removes it 30 days later (the privacy policy says so). To
restore them all:

```bash
docker compose -f docker-compose.prod.yml cp backups/uploads/. api:/app/uploads/
```

The service expires nothing while the uploads are not the volume it copied from (it logs "uploads
volume replaced" and the monitor alerts): after restoring a lost volume, remove `backups/uploads-volume-id`.

After restoring a database dump, menu photos deleted since that dump are in
`backups/uploads-deleted/`; copy them back the same way:

```bash
docker compose -f docker-compose.prod.yml cp backups/uploads-deleted/. api:/app/uploads/
```

`docker compose -f docker-compose.prod.yml down -v` deletes the volumes and with them the database and the uploaded images.

### HTTP/2

The Nginx sites of this project have `http2 on;` (nginx 1.25 or later). On a server set up before that
was added, turn it on in the installed files and reload:

```bash
sudo sed -i --follow-symlinks '/listen 443 ssl; # managed by Certbot/a\    http2 on;' \
  /etc/nginx/sites-enabled/codeqlick.com.conf /etc/nginx/sites-enabled/api.codeqlick.com.conf \
  /etc/nginx/sites-enabled/stats.codeqlick.com.conf
sudo nginx -t && sudo systemctl reload nginx
curl -sI --http2 https://codeqlick.com/en | head -1   # HTTP/2 200
```

### Nginx hardening

Nginx must not show its version (`Server: nginx`, not `nginx/1.28.3 (Ubuntu)`) on any site of the
server, client sites included. Ubuntu's `/etc/nginx/nginx.conf` already sets `server_tokens` in
its `http` block (to `build`, the full version), so it is changed there, not added in `conf.d`
(a second `server_tokens` makes `nginx -t` fail):

```bash
sudo cp /etc/nginx/nginx.conf /etc/nginx/nginx.conf.bak
sudo sed -i 's/^\(\s*\)server_tokens [a-z]*;/\1server_tokens off;/' /etc/nginx/nginx.conf
sudo nginx -t && sudo systemctl reload nginx
curl -sI https://codeqlick.com/en | grep -i '^server'   # server: nginx
```

### Security headers and the Content Security Policy

The website and the API send every protective header themselves (architecture 6.4, decision
109), so no Nginx site needs a change and the installed (certbot-edited) sites stay as they are.
Check them on every host:

```bash
for h in codeqlick.com meetings.codeqlick.com citas.codeqlick.com menu.codeqlick.com account.codeqlick.com status.codeqlick.com \
  api.codeqlick.com; do
  echo "== $h"; curl -sI "https://$h/en" | grep -iE '^(content-security|strict-transport|permissions|x-frame|cross-origin-opener|referrer)'
done
```

The website's strict policy (a nonce per response, no inline scripts) is **enforced** in production
since 2026-12-28, and on staging. What it blocks lands in Admin → Errors as "CSP" groups (no email;
extensions' reports are dropped). Groups from before that day are noise: until then every script of
ours was reported by mistake.

If it ever breaks a page, go back in a minute while it is fixed: `WEB_CSP_ENFORCE=false` in
`/srv/codeqlick/.env` and `docker compose -f docker-compose.prod.yml up -d web` (no rebuild). The
previous policy is enforced then and the strict one only reports. Take the line out afterwards: the
console and the admin panel rely on the strict one. A `CSP_ENFORCE` line left in that file does
nothing.

`/.well-known/security.txt` is answered by the website on every host, with `Expires` made per
request (364 days ahead), so it never needs a yearly update.

### Email authentication (SPF, DKIM, DMARC)

Outgoing email goes through OVH's SMTP as `hello@codeqlick.com`. Receivers trust it only if the
domain's DNS says OVH may send for it (SPF), OVH signs it (DKIM) and the domain publishes a policy
(DMARC). To read the public records (the zone is edited in OVH's manager, Web Cloud → Domains →
codeqlick.com → DNS zone):

```bash
dig +short TXT codeqlick.com | grep spf1
dig +short TXT ovhmo-selector-1._domainkey.codeqlick.com
dig +short TXT ovhmo-selector-2._domainkey.codeqlick.com
dig +short TXT _dmarc.codeqlick.com
```

What is expected: one SPF record with `include:mx.ovh.com` ending in `~all` or `-all` and at most
10 DNS lookups; a DKIM key on `ovhmo-selector-1._domainkey` and `ovhmo-selector-2._domainkey`
(OVH adds both CNAMEs when DKIM is turned on for the domain, Web Cloud → Emails → DKIM); and a
DMARC record on `_dmarc` at `p=quarantine` (or `p=reject`) with `rua=` for the daily reports.
Raise DMARC from `p=none` to `p=quarantine` only after the reports show OVH's mail passing.

### Monitoring

`deploy/monitor/monitor.sh` runs from the deploy user's crontab every 5 minutes. It checks:

- the public site and API (through Nginx and TLS);
- the Docker health of `db`, `api`, `web`, `backup`, `umami` and `site-builder`, plus `cloud-pg` and `cloud-storage` when `COMPOSE_PROFILES` includes `cloud-data` (`backup` is unhealthy without a dump from the last two days);
- disk use (alerts at 85 %, `MONITOR_DISK_LIMIT`). Below `CLOUD_DISK_MIN_GB` free (15 GB) Codeqlick also stops growing on its own: architecture 4.13 "Disk guard";
- the TLS certificates (alerts at 14 days left).

It emails `ALERT_TO` (in production `admin@codeqlick.com`; default: `LEADS_NOTIFY_TO`) through the site's SMTP account with `curl`. The email uses the same branded design as the client emails: the API image builds it (`dist/scripts/monitor-email.js`, with `docker compose run`, so even with the API stopped). If Docker can't build it, a plain-text email goes instead. It writes only when the result changes, with no reminders in between. A problem must show up in two checks in a row (10 minutes) before the alert email goes out, so a deploy's restart doesn't trigger one. A "Resolved" email follows when everything is back. State and a log of alerts live in `~/.codeqlick-monitor/`.

```bash
crontab -l                                  # */5 * * * * /srv/codeqlick/deploy/monitor/monitor.sh
./deploy/monitor/monitor.sh --test          # send a test email
cat ~/.codeqlick-monitor/monitor.log        # past alerts
```

It runs on the server itself, so it can't report the whole server going down. An external check
(e.g. UptimeRobot on `https://codeqlick.com/en` and `https://api.codeqlick.com/v1/health`) covers
that.

### Analytics (Umami)

Cookieless visit statistics, no consent banner needed. `umami` and its database `umami-db` run
next to the site. Visitors' browsers never reach Umami: the site serves the tracker and forwards
its events at `/api/stats/*`. Admin and portal pages are not tracked; neither are visitors with
"Do Not Track" on. Sent contact requests are counted as the `contact-sent` event.

Set-up (once): put `UMAMI_DB_PASSWORD` and `UMAMI_APP_SECRET` in `.env` (`openssl rand -hex 24`
each) and deploy. Then sign in to the dashboard (first login `admin` / `umami`), **change that
password**, add the website `codeqlick.com`, copy its id to `UMAMI_WEBSITE_ID` in `.env` and
run `./deploy/deploy.sh --no-pull` (the website reads it when it starts; it isn't built into the image).

The dashboard is at https://stats.codeqlick.com (user `admin`, password `UMAMI_ADMIN_PASSWORD` in
`.env`). It needs a DNS `A` record for `stats` and its Nginx site, installed once with sudo:

```bash
sudo cp /srv/codeqlick/deploy/nginx/stats.codeqlick.com.conf /etc/nginx/sites-available/
sudo ln -s /etc/nginx/sites-available/stats.codeqlick.com.conf /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d stats.codeqlick.com
```

Without it, open the dashboard (it listens on `127.0.0.1:3020`) through an SSH tunnel at
http://localhost:3020:

```bash
ssh -N -L 3020:127.0.0.1:3020 cqadmin@<server>
```

Analytics is not part of the daily backups: losing it loses statistics, nothing else.

### Locked out of two-step verification

If someone lost both their phone and their recovery codes, turn two-step verification off for
them; they sign in with their password and can set it up again from their account page:

```bash
docker compose -f docker-compose.prod.yml exec -T db psql -U codeqlick -d codeqlick -c \
  "UPDATE users SET totp_secret = NULL, totp_enabled_at = NULL, totp_last_step = NULL,
   totp_recovery_hashes = '{}' WHERE email = 'person@example.com';"
```

## Staging

A second copy of the website and API on the same server, to try a branch before it reaches
production: https://staging.codeqlick.com, behind the team's password. It runs from its own
checkout (`/srv/codeqlick-staging`) as the `codeqlick-staging` Compose project
(`docker-compose.staging.yml`): its own database, API and website on `127.0.0.1:3011`/`4011`, and
Mailpit, which keeps every email instead of sending it (inbox at https://staging.codeqlick.com/mail/).
Stripe, OVH, Umami, the site builder and coturn are off.
Staging keeps **building its images on the server** (a branch has no published images): `deploy/staging.sh` is unchanged and its compose file names no registry image.

### Put a branch on staging

Actions → **Staging** → Run workflow, with the branch. Tick **With data** to first replace
staging's data with production's newest backup (`/srv/codeqlick/backups`) and uploaded files: the
way to see a migration run on real data before merging. That copy loses everyone's sessions, their
two-step verification (staging doesn't ask for it) and the clients' stored access. Passwords are
the same as in production.

On the server, as the deploy user, the same thing:

```bash
cd /srv/codeqlick-staging
./deploy/staging.sh my-branch               # or: ./deploy/staging.sh my-branch --with-data
```

### One-time setup

1. **DNS:** an `A` record (and `AAAA` if the others have one) for `staging.codeqlick.com` pointing
   at the server, like `codeqlick.com`.
2. **Checkout and settings** (deploy user):

   ```bash
   git clone https://github.com/Codeqlick/Codeqlick.git /srv/codeqlick-staging
   cd /srv/codeqlick-staging
   cp deploy/.env.staging.example .env && chmod 600 .env
   nano .env      # new secrets: openssl rand -hex 24 / openssl rand -base64 48
   ./deploy/staging.sh
   ```

3. **Nginx, password and TLS** (root):

   ```bash
   sudo apt install apache2-utils     # for htpasswd, if missing
   sudo htpasswd -c /etc/nginx/staging.htpasswd codeqlick
   sudo chown root:www-data /etc/nginx/staging.htpasswd && sudo chmod 640 /etc/nginx/staging.htpasswd
   sudo cp /srv/codeqlick-staging/deploy/nginx/staging.codeqlick.com.conf /etc/nginx/sites-available/
   sudo ln -s /etc/nginx/sites-available/staging.codeqlick.com.conf /etc/nginx/sites-enabled/
   sudo nginx -t && sudo systemctl reload nginx
   sudo certbot --nginx -d staging.codeqlick.com
   ```

4. **The workflow** needs nothing more: it uses the deploy key, whose `deploy/ci-deploy.sh` reads
   `staging <branch> [--with-data]` and runs the script in `/srv/codeqlick-staging` (it refuses
   anything else). Keep `/srv/codeqlick` on a `main` that has this version of `ci-deploy.sh`.

The staging containers use memory and disk while they run. Stop them when not needed:
`docker compose -f docker-compose.staging.yml down` (add `-v` to also delete staging's data).

## Notes

- The OpenAPI UI (`/docs`) is disabled in production.
- Auth cookies are `Secure` in production, so sign-in only works over HTTPS.
- `.env` holds every secret; it is git-ignored and should stay readable only by the deploy user.

## Client sites

Static client sites are served by the host's Nginx straight from
`/srv/codeqlick/sites/<name>/current`. There are two kinds:

- **Managed sites** (basic websites): their content lives in the platform's database and the
  `site-builder` service builds them from the template in `codeqlick-sites/web-basica` whenever it
  changes. `deploy/sites/sync-sites.sh` (cron, every minute) publishes their domains.
- **Custom sites**: their own repository (a copy of the template or anything static), built and
  uploaded from the machine that has it with `deploy/sites/publish-site.sh`.

Both go through:

- `deploy/sites/cq-site`, run as root through `sudo`: creates or removes the Nginx site
  (`/etc/nginx/sites-available/cq-site-<domain>.conf`) and its Let's Encrypt certificate. It only
  touches its own files and refuses domains another site already serves (domfeliu, circlesfera…).
- `deploy/sites/publish-site.sh`, run from the machine that has the site's repository: builds it,
  uploads it as a new release (the last 5 are kept), switches `current` to it and, the first time,
  calls `cq-site`.

### One-time setup (root)

The deploy user has no sudo. Install a root-owned **copy** of the helper (never a link to the
checkout: the deploy user can edit it) and allow only that command:

```bash
sudo install -o root -g root -m 755 /srv/codeqlick/deploy/sites/cq-site /usr/local/sbin/cq-site
echo 'cqadmin ALL=(root) NOPASSWD: /usr/local/sbin/cq-site' | sudo tee /etc/sudoers.d/cq-site
sudo chmod 440 /etc/sudoers.d/cq-site && sudo visudo -c
```

Repeat the `install` line whenever `deploy/sites/cq-site` changes. Then, as `cqadmin`:

```bash
mkdir -p /srv/codeqlick/sites
echo "SITES_USER=$(id -u):$(id -g)" >> .env
echo "SITE_BUILDER_TOKEN=$(openssl rand -hex 32)" >> .env
(crontab -l; echo '* * * * * /srv/codeqlick/deploy/sites/sync-sites.sh') | crontab -
```

`site-builder` runs as `SITES_USER` so the releases it writes belong to the deploy user; the API
calls it with `SITE_BUILDER_TOKEN` inside the Docker network (it publishes no port). Its log of
published domains is `~/.codeqlick-sites.log`.

Request previews (`<name>-<random>.demo.codeqlick.com`) are built by the same builder; when one
expires the builder leaves a `remove` file in its folder and `sync-sites.sh` unpublishes it
(`cq-site remove`) and deletes the folder.

DNS: demos and previews live under `*.demo.codeqlick.com` (one wildcard `A` record to the
server). A client's own domain needs its `A` records (`@` and `www`) pointing at the server before
publishing (see "Client domains" for the managed ones); without it `cq-site` publishes over HTTP only and exits with 3, and running it
again later adds HTTPS.

### Client domains (OVH)

Clients register and pay their own domain (architecture, decision 15). To connect it without
their password, they make the team's OVH account its **technical contact**; the API then points
the apex and `www` at the server and reads the expiry (also for `.es`). Without the keys below,
availability comes from RDAP (unknown for `.es`) and clients point their DNS themselves.

1. Create the keys at <https://eu.api.ovh.com/createToken/> (signed in with the team's account),
   with no expiry and these rights:

   | Method | Path |
   |---|---|
   | GET | `/domain`, `/domain/*` |
   | GET, POST, PUT, DELETE | `/domain/zone/*` |
   | POST | `/order/cart` |
   | GET | `/order/cart/*` |

2. Add them to `/srv/codeqlick/.env` with the account ID (the NIC handle, `xx12345-ovh`, top right
   in the OVH manager) and the server IP, then deploy (or `docker compose -f
   docker-compose.prod.yml up -d api`):

   ```bash
   OVH_APPLICATION_KEY=…
   OVH_APPLICATION_SECRET=…
   OVH_CONSUMER_KEY=…
   OVH_NIC_HANDLE=xx12345-ovh
   SITES_SERVER_IP=54.37.159.171
   ```

The portal shows clients the NIC handle and the IP. Each change OVH's API makes to a zone is in
the admin activity log; MX and other records are never touched.

## Codeqlick: builds from Git

Builds from Git (architecture 4.13, 8.4) need a GitHub App and the build agent, which for now
runs on this VPS with every build sandboxed (decision 41). Until both exist, the Git tab says it
isn't set up and nothing else changes.

### 1. The GitHub App

In GitHub → the **Codeqlick** organisation → Settings → Developer settings → GitHub Apps → **New
GitHub App**:

| Setting | Value |
|---|---|
| Name | `Codeqlick Cloud` (the App's name stays: it is what GitHub shows on the commit statuses; its slug, e.g. `codeqlick-cloud`, goes in `GITHUB_APP_SLUG`) |
| Homepage URL | `https://codeqlick.com` |
| Callback URL | `https://codeqlick.com/github/setup` |
| Request user authorization (OAuth) during installation | **on** |
| Setup URL | (greyed out with the above: GitHub uses the callback) |
| Webhook | active, URL `https://api.codeqlick.com/v1/cloud/github/webhook`, a secret (`openssl rand -hex 32`) |
| Repository permissions | Contents: Read-only · Metadata: Read-only · Pull requests: Read and write · Commit statuses: Read and write |
| Subscribe to events | Push · Pull request (installation events are always sent) |
| Where can it be installed | Any account |

**After the console moved to codeqlick.com** (done on 2026-12-29, before the switch): the two fields above of the App already created were changed to these values in its settings page on GitHub (the second is called "Redirect URI" there now). The old host answers `410` and redirects nothing, so installing the App from GitHub would fail with the old ones. No `.env` step is left: the API reads the console's address from `CONSOLE_URL` (default `https://codeqlick.com`) and ignores an older `CLOUD_URL` line of `/srv/codeqlick/.env`.

Then: note the **App ID** and the **Client ID**, generate a **client secret** and a **private key**
(a `.pem` file), and add to `/srv/codeqlick/.env`:

```bash
GITHUB_APP_ID=123456
GITHUB_APP_SLUG=codeqlick-cloud
GITHUB_APP_CLIENT_ID=Iv23li…
GITHUB_APP_CLIENT_SECRET=…
GITHUB_APP_WEBHOOK_SECRET=…            # the webhook's secret
GITHUB_APP_PRIVATE_KEY="$(awk 'NF {printf "%s\\n", $0}' codeqlick-cloud.private-key.pem)"
CLOUD_BUILDER_TOKEN=$(openssl rand -hex 32)
```

(the private key goes on one line with `\n`; the command above writes it so) and recreate the API:
`docker compose -f docker-compose.prod.yml up -d api`.

### 2. The build agent

For now it runs **on this VPS** (decision 41): every build runs under gVisor (`runsc`, a
user-space kernel), on Docker's default bridge, and a firewall (`deploy/builder/firewall.sh`)
drops everything from that bridge to the host and to private networks, so a build only reaches
the internet. Docker is **reloaded**, not restarted, to add the runtime: the running containers
(this project's and the others') keep running. As root:

```bash
sudo bash /srv/codeqlick/deploy/builder/setup-builder.sh
journalctl -u codeqlick-builder -f        # "claiming builds from … (runtime: runsc)"
```

It clones the agent from `/srv/codeqlick` into `/opt/codeqlick-builder`, copies
`CLOUD_BUILDER_TOKEN` from `.env` into `/etc/codeqlick-builder.env`, and starts the agent only
after a sandboxed container has reached npm and failed to reach the host. To update the agent
after a deploy that changes it, with no build running: `sudo sh /srv/codeqlick/deploy/builder/update.sh` (on a build server of its
own, `sudo /opt/codeqlick-builder/update.sh`).
It also lets the agent upload sites of up to 50 MB through the API's Nginx site
(`deploy/api-uploads.sh`); read its output, a warning there doesn't stop the update.

**Moving to a dedicated server** later (2 vCPU, 4 GB, 40 GB, Ubuntu, only SSH open) is the same
script: add a read-only deploy key of that server to the repository, then
`git clone git@github.com:Codeqlick/Codeqlick.git /opt/codeqlick-builder` and
`sudo bash /opt/codeqlick-builder/deploy/builder/setup-builder.sh`, put the token in
`/etc/codeqlick-builder.env`, `sudo systemctl restart codeqlick-builder`, and on this VPS
`sudo systemctl disable --now codeqlick-builder`.

## Codeqlick: the apps' machine (architecture 8.5, slice 1)

> **For later: don't order a machine.** Apps run on the production VPS for now, inside virtual
> machines (architecture 8.5, "Where it runs"). This section is for the day they move.

A machine of its own will run the team's apps in sandboxes. This slice only installs and proves
the machine: Docker, gVisor, a firewall, disk quotas, Caddy and a WireGuard tunnel to this VPS. It is
installed by an Ansible playbook (`deploy/runner/ansible/`, architecture 8.6 part 3) that you run on
the machine itself with `deploy/runner/run.sh`: no key goes from one server to the other, and the
only thing you need on your PC is `ssh`.
There is no runner yet. Nothing here changes the production stack or the other projects; the
VPS's end of the tunnel (step 2) only adds firewall rules that match the `wg0` interface.

**What to order** (only when you are ready to install it): an OVH VPS with **Ubuntu 24.04**,
**x86-64**, about 4 vCPU and 8 GB, in the same region as this VPS, with your SSH key. Never run
this on the production VPS (the playbook refuses). Write down its public IPv4 address.

All steps use `sudo`. `<VPS-IP>` is this VPS's public IPv4 address, `<APPS-IP>` the new machine's.

1. **On the new machine**: install everything and get its public key.

   ```bash
   ssh ubuntu@<APPS-IP>      # from your PC; the user is the one OVH gives you
   sudo apt-get install -y git
   sudo git clone https://github.com/Codeqlick/Codeqlick.git /opt/codeqlick-runner
   sudo sh /opt/codeqlick-runner/deploy/runner/run.sh --vps-ip <VPS-IP>
   ```

   The script installs Ansible in a virtual environment of its own (exact version, every file
   checked against its hash) and runs the playbook. It takes a few minutes and ends with a block of
   local checks (all PASS, "PARTIAL" because the tunnel isn't there yet) and **this machine's public
   key**. To see what a run would change without changing it, add `--check --diff` (meaningful once
   the machine is set up). Only SSH and WireGuard (from this
   VPS's address) are open from this point on, and Docker refuses to start without the firewall.
   Its private key stays on it and is never printed. The ports left open for SSH are the ones sshd
   listens on now: **run this script again before you change the SSH port**, or the firewall will
   lock you out; and it stops if it finds no SSH port.

2. **On this VPS**: the tunnel's end. It installs `wireguard-tools`, creates `wg0` with the address
   `10.77.0.1` and the guard rules, and prints **this VPS's public key**. It refuses to continue if
   a `wg0` or `10.77.0.0/30` is already in use here. Merging the branch may trigger no CI (only
   `deploy/` and docs change), so **run the Deploy workflow by hand** (Actions, Deploy, Run workflow)
   first, or the script is not on this VPS yet.

   ```bash
   sudo sh /srv/codeqlick/deploy/runner/vps-tunnel.sh install --runner-ip <APPS-IP> --runner-public-key <key from step 1>
   ```

   Docker is neither restarted nor reloaded, and no existing rule or chain is flushed or replaced;
   a re-run moves the guard back to the top of `INPUT` and `DOCKER-USER`, and nothing from this VPS's
   containers can leave through `wg0`.

3. **On the new machine again**, with this VPS's key (idempotent; the tunnel isn't restarted):

   ```bash
   sudo sh /opt/codeqlick-runner/deploy/runner/run.sh --vps-ip <VPS-IP> --vps-public-key <key from step 2>
   ```

4. **Prove it**, one command on each machine. Every line must say PASS and the last line must say
   `0 failed`; the exit status is non-zero otherwise, and a check that couldn't run counts as a
   failure.

   ```bash
   # new machine (--with-docker-restart restarts Docker once and checks everything again)
   sudo sh /opt/codeqlick-runner/deploy/runner/check-runner.sh --with-docker-restart
   # this VPS
   sudo sh /srv/codeqlick/deploy/runner/vps-tunnel.sh check --runner-ip <APPS-IP>
   ```

   What you should see: apps reach npm and public addresses (this VPS's `443` too) but time out
   on the host, on another app, on every private range, on the tunnel and on port 25 (each with a
   control that the destination does answer); a port that Docker publishes on this VPS
   (`cloud-pg`, the teams' databases, on `5432`, or the one in `CQ_CHECK_DOCKER_PORT`) answers at its public address
   and is closed through the tunnel; the disk quota refuses a write over its limit; the
   VPS's `wg0` takes only replies; the apps' machine can't open a connection through the tunnel
   while this VPS answers at its public address.

5. **Reboot the new machine** and run the first command of step 4 again (without
   `--with-docker-restart`): the firewall, the tunnel, Caddy and the disk must come back on their
   own. From a third computer, `nmap -Pn -p- <APPS-IP>` should show only SSH (and
   `nmap -Pn -sU -p 51820 <APPS-IP>` nothing but `open|filtered`).

What only the real machines prove: the `Runner machine` workflow runs the playbook for real on a
GitHub VM, twice (the second run must change nothing), and then the checks above without the tunnel;
but the OVH image, the order at boot after a reboot, the tunnel and this VPS's end are proven only by
steps 4 and 5. If a line fails, read it: it says what it wanted and
what it got.

**The pieces.** Versions and checksums are pinned in `deploy/runner/ansible/roles/runner/vars/main.yml`
(Docker and containerd from Docker's signed repository, gVisor from its release bucket with SHA-512,
Caddy with SHA-256); Docker, containerd and Caddy are held with `dpkg`, so raise the pins by hand for
security updates and run `run.sh` again (it is safe to re-run). The firewall is an nftables table
(`inet codeqlick`) in `/etc/nftables.conf`, loaded by the system's `nftables` service before the
network and before Docker (Docker's unit requires it, loads the rules again before it starts and refuses to start without the table); `nft list table inet codeqlick` shows it. Stopping the `nftables` service therefore stops Docker, and an update of the `nftables` package restarts it (the apps keep running: `live-restore`).
`codeqlick-runner-quota set <folder> <id> <MB>` (XFS project quotas, mounted at
`/var/lib/codeqlick-runner` from `/var/lib/codeqlick-runner.img`), Caddy on `10.77.0.2:8080` only,
and `/etc/codeqlick-runner/runner.env` (no secrets). The size of the disk image is fixed when it
is created (`--disk-gb`; the default is 60% of the free space, reserved at once).

**Updating** (new pins, a new version of the playbook): on the new machine `sudo git -C /opt/codeqlick-runner pull --ff-only`, then run `run.sh` again with the same options (it keeps the peer, upgrades Docker, containerd, gVisor and Caddy to the pins, and stops if an installed version is newer than its pin unless you add `-e runner_allow_downgrade=true`). The pins of Ansible itself are in `deploy/runner/ansible/requirements.txt` (rewritten with `uv pip compile --generate-hashes` from `requirements.in`). On this VPS the scripts come with the deploy; run `vps-tunnel.sh install` again with the same arguments to renew the guard.

**Do not disable IPv6 in the kernel** with the kernel parameter `ipv6.disable=1` on the new machine: the firewall's table is in the `inet` family (IPv4 and IPv6), its service may then fail, and Docker, which refuses to start without it, stops with it. (`net.ipv6.conf.all.disable_ipv6=1` works.)

**How to undo.**

- On this VPS: `sudo sh /srv/codeqlick/deploy/runner/vps-tunnel.sh remove` stops `wg0`, removes the
  guard rules, the units and the configuration (the private key stays unless you add `--purge-key`);
  `iptables-save` is then what it was before. Nothing else here was touched, so there is nothing
  else to undo.
- On the new machine: nothing depends on it yet; cancel the VPS in OVH's panel, or run
  `run.sh` again. `sudo systemctl disable --now wg-quick@wg0 caddy` takes the tunnel and Caddy down.

## Public documentation (docs.codeqlick.com)

The documentation site (`codeqlick-docs/`, architecture 4.13 and decision 53) is a static site that
Codeqlick itself builds and hosts, from this repository. The Deploy workflow doesn't touch
it, and `.github/workflows/docs.yml` only gates pull requests. Until the steps below are done
nothing changes: the console keeps its own `/docs` page. Run them once, in order, after the pull
request is merged and deployed:

1. **Create the project.** In the console (codeqlick.com/en/console) open the Codeqlick team and create
   a project with the slug `codeqlick-docs` (`docs` itself is reserved).
2. **Connect the repository.** In the project's Git tab connect this repository (the GitHub App
   must be installed on it, see "Codeqlick: builds from Git") and set: root folder
   `codeqlick-docs`, install `npm ci`, build `npm run build`, output `dist`, Node 24, production
   branch `main`, "build other branches" off and "build pull requests" off (CI already builds
   every pull request; a Cloud preview for each would only cost builds).
3. **Allow the domain.** On the server, edit `/srv/codeqlick/.env`:

   ```
   CLOUD_PLATFORM_TEAM_ID=<the Codeqlick team's id>
   CLOUD_PLATFORM_DOMAINS=docs.codeqlick.com
   ```

   The first is the id (not the slug) of the Codeqlick team: read it from `GET /v1/cloud/me`
   (`teams[].id`, with an API token or session) or with `SELECT id FROM cloud_teams WHERE slug =
   'codeqlick';` in psql. The second is a comma-separated list of exact domains. Then recreate the API:

   ```bash
   cd /srv/codeqlick && docker compose -f docker-compose.prod.yml up -d api
   ```

4. **DNS.** At OVH (DNS zone of `codeqlick.com`) add the `A` record `docs.codeqlick.com` pointing
   to `SITES_SERVER_IP` (the same address the other Cloud and client-site records use).
5. **Add and verify the domain.** In the project's Domains tab add `docs.codeqlick.com`, create
   the TXT record the console shows, then press "Check now". When it is verified, the cron of
   `sync-sites.sh` publishes it with its own certificate (`cq-site add docs.codeqlick.com cloud
   codeqlick-docs`) within a few minutes.
6. **Point the console at it.** Set `CLOUD_DOCS_URL=https://docs.codeqlick.com` in
   `/srv/codeqlick/.env` and recreate the web service:

   ```bash
   cd /srv/codeqlick && docker compose -f docker-compose.prod.yml up -d web
   ```

   `/cloud/docs` then redirects to the documentation site and the console, landing and emails link
   there. To go back, empty the variable and recreate `web`.

Check: `curl -sI https://docs.codeqlick.com/en/` answers `200` and
`https://docs.codeqlick.com/sitemap-index.xml` exists.

### Publishing a draft page

Pages of features that haven't merged are `draft: true` in their front matter, in both languages
(`src/content/docs/en/...` and `.../es/...`), and the site neither builds nor lists them. When the
feature has merged and runs in production, remove `draft: true` from both files in the same pull
request; merging to `main` publishes the page. CI fails if one language has no twin.

## DNS records and Nginx sites from a playbook (architecture 8.6, part 4)

`deploy/production/run.sh` brings Codeqlick's own Nginx sites to their described state with
Ansible, on the server itself, as root: the web apps' sites and the account and status sites
(with their certificates), the redirects of the brand's other domains (`REDIRECT_DOMAINS` in
`.env`), Cloud's hosting site with its protection snippets and key file, the S3 site (when
`CLOUD_STORAGE_ENDPOINT` is set), and the two blocks Cloud needs in the API's site. For the hosting
and S3 sites, the redirects and the subdomains it is the only way; for the API's site it does what
`api-uploads.sh` does, and adopts what the older scripts left. It also removes the program and the
sudo rule with which a release used to publish subdomains as root. The wildcard certificate and the
`cloud/` folders stay for now with `setup-cloud.sh`.

Before the sites it looks at the DNS records at OVH of those same names (the apps', `@` and `www` of
`REDIRECT_DOMAINS`, `@`, `*` and an existing `www` of `CLOUD_HOSTING_DOMAIN`), with the OVH keys in `.env`. It creates
the ones that are missing and points here those OVH left on its parking page. **A record that points
anywhere else is never changed**: the run says which one and goes on; change it in OVH if it should
be here. When a redirect domain or the hosting domain itself points elsewhere, its `www` and its
wildcard stay as they are too. The only record it deletes is OVH's default `CNAME` from a redirect domain's `www` to that
domain, to put the `A` record in its place. Check mode only reads, and shows each change as `would be: …`. If OVH's API fails the run
stops before it writes anything of Nginx's: run it again, or add `--skip-tags dns` to do the rest.
A release never runs it. It never restarts Nginx (`nginx -t`, then reload; if Nginx rejects what
it wrote, the previous files are put back) and never touches `/srv/domfeliu`, `/srv/circlesfera*`
or any Nginx file it doesn't name (`nginx.conf`, `conf.d`, other projects' sites), nor any sudo rule
except the releases' old one, `/etc/sudoers.d/codeqlick-webapps`.

The first time, always check mode. It writes nothing under `/etc` and never reloads Nginx. The
first run installs Ansible: it says so, and then nothing moves on the screen for a few minutes. Type
your password before pasting the command (`sudo -v` on its own asks for it). The only things it
installs, with a real run too, are the package `python3-venv` (only if missing: it first simulates the installation with `apt-get -s` and stops with a message, installing nothing, if
that would upgrade or remove any package already installed: then look at the list it tells you to
print, and upgrade those at a quiet time, because it can restart services the other projects use) and
Ansible in `/opt/codeqlick-ansible` (exact version, every file checked against its hash). Only one run goes at
a time, check mode included: a second one stops at once saying so (a lock on
`/run/codeqlick-production.lock`, held until the run ends, also when the SSH session that
started it dropped and the run kept going). First wait for the release that merging makes (it updates
`/srv/codeqlick`; don't `git pull` by hand: a checkout ahead of what a waiting release expects
makes `deploy.sh` refuse it). If the merge changed only `deploy/` and docs and no Deploy run
appears, run the Deploy workflow by hand. Then:

```bash
cd /srv/codeqlick && git log -1 --format=%h   # the commit you expect
sudo sh deploy/production/run.sh --check --diff 2>&1 | tee /tmp/production-check.log
tail -n 5 /tmp/production-check.log
```

Read the diff. On a server the scripts set up, the recap should say `changed=0`
(`changed=2` once where `setup-webapps.sh` had run: its sudo rule and its program go); any `changed`
task shows the file and the lines that would change (a site written before a template changed, a
missing block, a mode). Messages in the log are notes, not errors: they say what the run leaves
alone and why (a name another file already serves, a certificate that waits for its DNS, the
hosting site waiting for its certificate). They are printed before certbot is asked for
anything, because a certbot failure comes after the reload: the sites the run made stay. If
Nginx's configuration is already broken (by anyone), the run stops before writing anything and
names the file. If the diff is what you expect:

```bash
sudo sh deploy/production/run.sh                  # the real run
sudo sh deploy/production/run.sh                  # again: must say changed=0
curl -sI https://codeqlick.com | head -n 1       # and the sites still answer
```

A run keeps the previous version of every file it writes in `/var/lib/codeqlick-sites/journal`
until it finishes, with the checksum of what it was about to write. If `nginx -t` rejects the
result it puts them back and says whether `nginx -t` passes again. If the run was killed (Ctrl-C, a
dropped SSH session), the next run finds that folder and puts back each file that is still what
the killed run left; a file someone changed since (certbot certifying a site the killed run made, a
release, a hand edit) is left alone with its link, and the run prints a note naming it. Then it does
its job, and reloads Nginx on every run. If `nginx -t` fails after a file was left alone, the
message says which files were not put back. To add a
brand domain (`REDIRECT_DOMAINS=codeqlick.es` in `.env`, several separated by spaces) run
the playbook: it makes the DNS records, the site and, once the names resolve here (run it again a few
minutes later if it says the certificate waits), the certificate, unless another file already serves
the domain. It needs certbot's `options-ssl-nginx.conf` for the hosting and S3 sites, which certbot
makes with the first site it certifies: a server with none yet isn't supported by this slice.

## Apps' virtual machine on this server (architecture 8.5, slice 1)

Apps will run in virtual machines on this server, apart from the other projects (architecture 8.5,
"Where it runs"). The role `apps` of the production playbook makes one, `owner`, as a proof: the
machine, its network and its firewall, Docker and gVisor inside it, and a check that proves the
isolation. There is no runner, no Caddy and no API work yet. The role does nothing unless you ask
(`-e apps_state=present` or `absent`), so every other run of the playbook leaves it alone.

All the commands run on this server, from the checkout, as root.

1. **See what it would do.** Check mode writes nothing, downloads nothing and starts nothing. It
   prints the readings the proof starts from (the firewall Docker uses, the policy of `FORWARD`,
   Nginx's `worker_connections`, the size of the connection table, the memory and disk available)
   and refuses, with the reason, when something in the architecture's list is not met: less than
   9 GiB of memory available, a disk that would be left with less than 50 GB, no `/dev/kvm`, a
   network range (`198.18.0.0/15`) that an address, a route or a line of Nginx's configuration
   already uses, or Docker not running with the `iptables-nft` firewall.

   ```sh
   cd /srv/codeqlick && sudo sh deploy/production/run.sh --tags apps -e apps_state=present --check --diff
   ```

2. **Create it.** It installs QEMU, the tools for the first-boot disk and nothing else (it stops
   before upgrading or removing any package), downloads Ubuntu 24.04's cloud image at its pinned
   release (580 MB, checked against its SHA-256), makes the machine's disk (36 GiB reserved), the
   unit `codeqlick-apps-vm@owner`, the bridge `cq-apps0`, the nftables tables `inet codeqlick_apps`
   and `bridge codeqlick_apps_l2` and the chain `CQ-APPS-FWD` in `DOCKER-USER`, starts the machine
   and, once it answers, runs the apps' machine's playbook inside it (the same Docker and gVisor,
   Caddy on the guest's own address, the disk of the apps with quotas, no tunnel): about ten minutes. Docker is neither configured nor restarted, and UFW and the
   other rules are not touched. Run it inside `tmux` (or `screen`): a dropped connection during the
   installation of the packages can leave `dpkg` half configured.

   ```sh
   cd /srv/codeqlick && tmux new -s apps
   sudo sh deploy/production/run.sh --tags apps -e apps_state=present
   ```

   Run it again: it changes nothing (`changed=0`).

3. **Check it.** One line per check, PASS or FAIL, and a non-zero exit status when any fails or
   could not run. It tests from root in the guest what the machine reaches (the internet, port 443
   and 5432 at this server's address: yes; this server's other addresses and services, Docker's
   gateways, a container of another Docker network, private ranges, port 25, forged source
   addresses, IPv6 and a router advertisement: no), what QEMU's own process can see and reach
   (`/srv`, Docker's socket, `127.0.0.1`), that gVisor runs, QEMU's memory, and how long a small
   server-rendered Node page takes in the guest against plain Docker here. It makes for a minute a
   network namespace, one container on a Docker network of its own and two listeners, and removes
   them; it never starts, stops or reconfigures Docker or touches anything of another project.
   Then, from inside an app (a container under gVisor in the guest), the same targets again with the
   same controls, and the apps' machine's own check (`deploy/runner/check-runner.sh --vm`), which the
   check sends into the guest and runs there: Docker and gVisor, what listens, the guest's firewall,
   Caddy, the disk with quotas, what an app reaches inside the guest, and that an app can't take more
   memory, CPU or disk than its share. That part takes a few minutes and prints nothing until it ends.
   It also tries the bridge's layer 2 with bounded bursts of frames from the guest's card (a few
   hundred, not a flood) and counts the bridge's address table and this server's neighbour table
   before and after. `--with-restart` and `--with-table-delete` also check again after restarting the machine and
   after deleting our rules (the guard puts them back within 10 seconds). `--quick` skips the speed
   comparison. A full run takes several minutes. Not tested here: our rules after `ufw reload`
   (reading UFW 0.36.2's source, a reload touches only its own chains and the default policies
   while `MANAGE_BUILTINS=no`, Ubuntu's default, so our rules should survive; the test is not run
   because it would turn this server's firewall off and on, and CI has no active UFW).

   ```sh
   cd /srv/codeqlick && sudo sh deploy/production/check-apps.sh
   cd /srv/codeqlick && sudo sh deploy/production/check-apps.sh --with-restart --with-table-delete
   ```

   Optional, later, at a quiet moment (not as the first check): `--with-load` fills the guest's
   memory, CPU, a modest disk write and connections for about 30 seconds while a listener here is
   timed. It ends by itself, and at once, in the guest too, if this server's available memory falls
   below 2 GiB, its load rises, or a small synced write to its disk takes more than a second (other
   projects' databases share that disk). The connection cap is tried only on port 5432 or 443 of
   this server's own address when nothing listens on it and Docker does not redirect it; otherwise
   the test says it was not tried here (CI tries it) and the rest of the load still runs.

   ```sh
   cd /srv/codeqlick && sudo sh deploy/production/check-apps.sh --quick --with-load
   ```

4. **Remove it, leaving no trace** (QEMU's packages stay). The machine, its disk and image, its
   user, units, rules, bridge and settings go; the firewall, sysctls, users, units and files are
   the same as before step 2, except what QEMU's packages themselves install: they enable and start
   their own `qemu-kvm.service` (and, inside a virtual machine, set KSM off), which stay with the
   packages. The test in CI compares everything else, after installing the packages.

   ```sh
   cd /srv/codeqlick && sudo sh deploy/production/run.sh --tags apps -e apps_state=absent
   ```

**Bringing the running machine up to date** (the update that adds Caddy and the disk with quotas to
the guest; the same steps for any later change of the role). The machine keeps its disk, its keys
and what it holds: nothing is recreated and it is not restarted, and the same command brings it up
from running, or from stopped and disabled (what `systemctl disable --now` leaves).

1. Have the merged version in `/srv/codeqlick`: the Deploy workflow puts it there. Do not `git pull`
   by hand (the section on releases above says why). Look at which version is there with
   `git -C /srv/codeqlick log -1 --oneline`, and run nothing until it is the merged one.
2. Look first. Quiet for the first 10 to 60 seconds (it prepares Ansible), then one line per task.
   It changes nothing and does not start the machine, so it stops before the guest.
   ```sh
   cd /srv/codeqlick && sudo sh deploy/production/run.sh --tags apps -e apps_state=present --check --diff 2>&1 | tee /tmp/apps-update-check.log
   ```
3. Run it, in `tmux`, with the output kept in a file. Which steps are quiet, and for how long:
   - the first seconds, while it prepares Ansible and refreshes the package lists (up to a minute);
   - **a stopped machine**: the task that starts it prints nothing, then "The machine answers on
     SSH" waits for the guest to boot, one to three minutes, and may print `FAILED - RETRYING`
     lines: they are waiting, not errors;
   - **the task "Docker, gVisor, Caddy and the disk with quotas in the machine"** shows nothing until
     it ends: about three to six minutes (it downloads Caddy, makes the 20 GB image inside the
     guest's 36 GiB disk and formats it; it takes no extra space on this server's disk, because the
     36 GiB were reserved when the machine was made).
   To see it work, open a second terminal and run the second command below: it follows the guest's
   own playbook line by line.
   ```sh
   cd /srv/codeqlick && tmux new -A -s apps
   sudo sh deploy/production/run.sh --tags apps -e apps_state=present 2>&1 | tee /tmp/apps-update.log
   sudo tail -f /var/lib/codeqlick-apps/owner-guest.log | tr -cd '[:print:]\n'   # in a second terminal (what the guest says, control characters removed)
   sudo journalctl -fu codeqlick-apps-vm@owner               # the machine itself, in a third
   ```
   What you will see at the end: a last line `production : ok=… changed=N … failed=0` (N is a few
   tens; with a stopped machine it includes the machine being enabled and started), and then the
   guest's last three lines. The machine ends running and enabled (`systemctl is-active
   codeqlick-apps-vm@owner`, `systemctl is-enabled codeqlick-apps-vm@owner`).
4. Run step 3's first command again: it must end with `changed=0` (a minute or two, quiet only in the
   task of the guest's playbook, which is then short).
5. Check it. The first lines come quickly; the part "Inside the guest: the apps' machine's own check"
   is silent for **four to eight minutes**, then prints its lines at once, each prefixed `guest| `.
   With `--with-restart` that part runs a second time after the machine restarts, so the whole
   command takes up to twenty minutes. Those lines are the guest's own report, and the host does not
   count them as its own proofs: it prints one line, "the guest reports N passed, 0 failed", and any
   `FAIL` of the guest's becomes a `FAIL` here. That part proves the machine's configuration (its
   firewall, Caddy, quotas and limits); the isolation from a hostile guest is proved by the lines
   the host makes itself, which do not take the guest's word. The totals are the host's (257 passed
   before this part existed, a few more now: the lines made from an app, with the rule that dropped
   each one named, the guest's or the host's).
   ```sh
   cd /srv/codeqlick && sudo sh deploy/production/check-apps.sh --with-restart --with-table-delete 2>&1 | tee /tmp/apps-check.log
   grep -A 1 '^FAIL' /tmp/apps-check.log; tail -n 3 /tmp/apps-check.log
   ```
   If a line about an app's limits of memory, CPU or disk fails, nothing running is affected (no app
   runs yet): send the line. What these lines show that the earlier checks could not is under
   gVisor, which is the thing being measured.

**The runner in the machine** (architecture 8.5, slice 2: the program that starts and watches apps,
`codeqlick-runner/`). The same command that brings the machine up to date installs it in the guest, from
the same checkout: the program's files (root's, nobody else can write them), the official Node 24 build at
a pinned version and SHA-256 (for the runner only), the three images of Node 20, 22 and 24 by the digests
the runner's own code pins, the apps' memory slice (4 GiB, no swap), the runner's service, and the guest
firewall's limits for apps (a little below the host's). The token is made inside the guest and never
leaves it; the run prints only its fingerprint, which is not a secret.

1. Look first (quiet for the first 10 to 60 seconds, then one line per task; it changes nothing). It shows
   what would change on the server, not inside the machine: the part in the guest is run only by step 2.
   ```sh
   cd /srv/codeqlick && sudo sh deploy/production/run.sh --tags apps -e apps_state=present --check --diff 2>&1 | tee /tmp/apps-runner-check.log
   ```
2. Run it, in `tmux`, with the output in a file. The task "Docker, gVisor, Caddy and the disk with quotas
   in the machine" now also downloads Node (about 40 MB, under a minute) and pulls three images (one to
   three minutes in all) and is **quiet for five to ten minutes**; a second terminal can follow it with
   `sudo tail -f /var/lib/codeqlick-apps/owner-guest.log | tr -cd '[:print:]\n'`. Nothing is
   restarted that does not need it: the apps' machine keeps running, and later the runner is restarted
   alone when its program or settings change (the apps it runs are Docker's containers and keep running).
   ```sh
   cd /srv/codeqlick && tmux new -A -s apps
   sudo sh deploy/production/run.sh --tags apps -e apps_state=present 2>&1 | tee /tmp/apps-runner.log
   ```
   The last lines say, for you: **the machine's address as the API sees it** and **the runner's token
   fingerprint** (64 hexadecimal characters). In the machine of this server the API sees the guest's own
   address (a private one, `198.18.0.2` for `owner`), not the server's public one: calls to the server's
   own address are not translated. Copy both.
3. Run step 2's command again: it must end with `changed=0` (a minute or two). It changes nothing and
   does not restart the runner.
4. Check it (the part inside the guest is silent for four to eight minutes, then prints its lines
   prefixed `guest| `):
   ```sh
   cd /srv/codeqlick && sudo sh deploy/production/check-apps.sh --quick 2>&1 | tee /tmp/apps-check.log
   grep -A 1 '^FAIL' /tmp/apps-check.log; grep 'guest| ' /tmp/apps-check.log | grep 'this runner yet\|accepts the runner'; tail -n 3 /tmp/apps-check.log
   ```
   Right now the API does not know this machine, so the line you will see is `the API does not accept
   this runner yet (401): normal until the owner adds this machine ...`. **That is a pass, not a failure:**
   the runner waits, asks again once a minute and starts nothing.
5. In the panel: Admin -> Cloud -> Máquinas de apps, add a machine with a name, `OWNER`, the address and
   the fingerprint from step 2. The runner is accepted within a minute or so: wait two
   minutes, run step 4 again and the line says "the API accepts the runner". Start the test app from Admin -> Cloud; on the server it answers with
   `curl -s -H 'Host: test-app.internal' -H 'X-Forwarded-Proto: https' http://198.18.0.2:8080/`.
6. A new token (if the old one could have been seen): `sudo sh deploy/production/run.sh --tags apps -e
   apps_state=present -e runner_new_token=true`, copy the new fingerprint, and change it in the panel.
   Until then the runner is refused (401) and what runs keeps running.

To stop only the runner, either of these (what it runs keeps running):
- In the panel, "Stop trusting it": its calls get a 401. Nothing is typed on any machine.
- On the server (the production VPS), type this one command, which logs into the guest and stops the runner there:
  `sudo ssh -i /etc/codeqlick-apps/owner.key -o UserKnownHostsFile=/etc/codeqlick-apps/owner.known_hosts
  root@198.18.0.2 systemctl disable --now codeqlick-runner`.

The next run of step 2 installs and starts the runner again. To stop everything, on the server: `sudo
systemctl disable --now codeqlick-apps-vm@owner`. To go back to a machine without the runner there is
nothing to undo on this server: stop the runner as above (or remove the machine, below, which removes the
runner and its token with it); the runner never touches Nginx, Codeqlick's own sites or another project.

To stop it without removing it: `sudo systemctl disable --now codeqlick-apps-vm@owner` (it asks the
guest to power off and waits up to 90 seconds before ending QEMU). After the guard has stopped it,
a run of step 2 starts it again.
If the machine does not start after the server moved to other hardware, `/dev/kvm` is gone: the
role refuses and nothing else on the server notices. Updating QEMU or the guest's kernel restarts
the machine, which stops its apps for a minute. The guard timer (`codeqlick-apps-guard.timer`)
compares the rules with ours every 10 seconds and stops the machine when it can't load them again.
The test in CI is `.github/workflows/apps.yml` (`deploy/production/test/apps.sh`), on Ubuntu 24.04
only; this server runs 26.04, so the first run here is also the first on that release. The lint is
in the Production server workflow.

## Other domains of the brand

Domains registered only to protect the brand (e.g. `codeqlick.es`) send every visit to
https://codeqlick.com with a permanent redirect that keeps the path. Once the domain is
registered at OVH with the team's account, add it to `REDIRECT_DOMAINS` in `/srv/codeqlick/.env`
(several separated by spaces) and run the playbook, check mode first ("DNS records and Nginx sites
from a playbook"):

```bash
cd /srv/codeqlick && sudo sh deploy/production/run.sh --check --diff
```

```bash
cd /srv/codeqlick && sudo sh deploy/production/run.sh
```

It points `@` and `www` at the server through OVH's API (replacing OVH's parking records; MX and
the rest stay), adds the Nginx site `redirect-<domain>.conf` and gets the certificate for both
names. Safe to run again; if the names don't resolve here yet, run it again a few minutes later.

To check it, both must answer `301`: `curl -sI https://codeqlick.es` and
`curl -sI https://www.codeqlick.es`. A certificate error means the last step didn't finish: run the
playbook again.

## Codeqlick: hosting

Developers' static sites (architecture 4.13 and 8.3) are served from `/srv/codeqlick/cloud`
under a hosting domain of their own (`CLOUD_HOSTING_DOMAIN`, decision 33: never codeqlick.com).
The console (codeqlick.com/en/console, a part of the website) publishes itself; **deploying stays off**
(the API answers 503) until this one-time setup is done.

1. Register the hosting domain (e.g. `codeqlick.app`) at OVH with the team's account, so its DNS
   zone is there and the API keys in `.env` can change it (`GET/POST/PUT/DELETE /domain/zone/*`).
2. Install the newer `cq-site` (it learnt the `cloud` kind for custom domains):

   ```bash
   sudo install -o root -g root -m 755 /srv/codeqlick/deploy/sites/cq-site /usr/local/sbin/cq-site
   ```

3. Run the setup with the domain:

   ```bash
   cd /srv/codeqlick && sudo ./deploy/setup-cloud.sh codeqlick.app
   sudo sh deploy/production/run.sh --check --diff
   ```

   Read what the playbook would change. Then:

   ```bash
   sudo sh deploy/production/run.sh
   docker compose -f docker-compose.prod.yml up -d api
   ```

   Don't release or recreate the API before the real run has ended without two notes: "The hosting
   site was not looked at" (it ends without an error and names what is missing: the certificate,
   `options-ssl-nginx.conf` or the key), and that the hosting domain "was left alone" (its record
   points elsewhere: change it in OVH). `CLOUD_HOSTING_DOMAIN` is already in `.env`, and the API
   would accept deployments that no Nginx site serves yet.

   The script creates the folders (owned by the API container's user, 1000:1000) and their pages,
   gets the wildcard certificate through OVH's DNS
   (`python3-certbot-dns-ovh`; renewed by certbot's timer), and saves `CLOUD_HOSTING_DOMAIN` and
   `CLOUD_PROTECTION_KEY` in `.env`. The playbook ("DNS records and Nginx sites from a playbook") adds
   the `@` and `*` A records, installs the hosting site and its snippets, and lets the API's site
   take 50 MB deployments. Both are safe to run again.

   Run the playbook again (check mode first) whenever `deploy/nginx/cloud-hosting.conf.template`,
   `cloud-storage.conf.template`, `cloud-protection.conf` or `cloud-rule-headers.conf` changes: a
   normal deploy does not touch those Nginx files. It checks them with `nginx -t`, puts the previous
   ones back if Nginx rejects them, and reloads.

   The pages visitors see on a hosted address (`deploy/cloud/pages`: nothing published, not found,
   suspended) are copied to `/srv/codeqlick/cloud/pages` by `setup-cloud.sh`, and by nothing else: a
   change to them reaches the server only when it runs again (it links to codeqlick.com since the
   old host went away; until then they show the old address).

Custom domains of Cloud projects are published by the same cron as client sites
(`sync-sites.sh`, through `cq-site add <domain> cloud <slug>`) once the API has verified them.
Deployments are not backed up: developers keep their sources and deploy again. To take a project
down, suspend it in Admin → Cloud.

### Password protection

A project can ask visitors for a password on its deployment addresses, or on everything (production
and custom domains too); architecture 4.13 "Password protection", 8.3 and decision 50. Nginx
enforces it with `auth_request` (`deploy/nginx/cloud-protection.conf`, included by the hosting site
and by every `cq-site … cloud` site): unprotected projects are answered from a marker-file check in
`cloud/protect/` (and, since `codeqlick.json` rules, a deployment's `.cq-rules`) and never reach the
API; protected ones, or those with rules, ask the API (`/v1/cloud/edge/check`, formerly
`/v1/cloud/protection/check`, on 127.0.0.1, with `CLOUD_PROTECTION_KEY`) and keep each answer 60 s. Until the steps below are
done, the API answers 503 when someone tries to turn it on. Once, as a user with sudo:

1. Run the setup again (the same domain), then the playbook. The setup creates
   `CLOUD_PROTECTION_KEY` in `.env` when it is missing and the folder `cloud/protect/`; the playbook
   writes the key for Nginx in `/etc/nginx/cq-cloud-protection-key.conf` (root, 600), installs
   the snippet as `/etc/nginx/snippets/cq-cloud-protection.conf` and the headers of `codeqlick.json`
   rules as `/etc/nginx/snippets/cq-cloud-rule-headers.conf`, creates the
   cache `/var/cache/nginx/cq-protect`, renders the hosting site again, makes the API's site answer
   404 for `/v1/cloud/protection/` and `/v1/cloud/edge/` and reloads Nginx. It stops if this Nginx lacks
   `ngx_http_auth_request_module` (Ubuntu's package has it: `nginx -V 2>&1 | grep -o auth_request`).

   ```bash
   cd /srv/codeqlick && sudo ./deploy/setup-cloud.sh codeqlick.app
   sudo sh deploy/production/run.sh
   docker compose -f docker-compose.prod.yml up -d api
   ```

   The new snippet calls `/v1/cloud/edge/check`; the API keeps `/v1/cloud/protection/check` as an
   alias for one release, so the order in which this and the password-protection release are
   deployed doesn't matter.

2. Install the newer `cq-site` (it includes the snippet and the rule headers in `cloud` sites,
   routes `try_files` through `$cq_path`, and refuses to write one without the snippets), then add each existing custom domain again so its site includes it too (the
   certificate is reused; `sync-sites.sh` only does this for new domains). Do it right after step 1:
   until it is done, the custom domains of a project set to "everything" are **not** protected
   (its `<slug>.codeqlick.app` addresses are):

   ```bash
   sudo install -o root -g root -m 755 /srv/codeqlick/deploy/sites/cq-site /usr/local/sbin/cq-site
   for f in /srv/codeqlick/cloud/domains/*; do
     [ -f "$f" ] && sudo cq-site add "$(basename "$f")" cloud "$(head -n 1 "$f")"
   done
   grep -L cq-cloud-protection /etc/nginx/sites-available/cq-site-*.conf  # Cloud domains must not be listed
   sudo nginx -t
   ```

   (The `grep -L` also lists client sites of the `static` and `proxy` kinds; they don't use it.)

3. Check it: `curl -sI https://<slug>.codeqlick.app/` answers as before for an unprotected project;
   turn protection on for a test project (console → Settings → Password protection) and the same
   request answers `302` to `/__codeqlick/password?next=/`; that page loads, and the right password
   lets you in. `curl -s -o /dev/null -w '%{http_code}\n' https://api.codeqlick.com/v1/cloud/protection/check`
   prints `404`, and so does `.../v1/cloud/edge/check`.

#### Bypass for automation

Architecture 4.13 "Bypass for automation" and 8.3, decision 80. The same check carries the
`X-Codeqlick-Bypass` header to the API (`X-Cq-Bypass`, from the `$cq_bypass` map in the hosting site)
and both cache keys include it, so a bypassed answer is never reused for a request without it. No new
key or variable, no change to `cq-site`. After the release that ships it, once, as a user with sudo,
run `cd /srv/codeqlick && sudo sh deploy/production/run.sh`: it
rewrites the snippet and the hosting site and reloads Nginx after `nginx -t`. Custom domains need
nothing more: they share the hosting site's `http`-level map and the rewritten snippet. Check it: with
a token from the console (`codeqlick protect bypass`) on a protected test project,
`curl -s -o /dev/null -w '%{http_code}\n' -H "X-Codeqlick-Bypass: $TOKEN" https://<slug>.codeqlick.app/`
prints `200`, without the header `302`, and with a wrong value `302`. Keep the header out of any
custom `log_format`.

### Redirects, rewrites and headers (`codeqlick.json`)

Architecture 4.13 and 8.3, decision 52. The same single `auth_request` as password protection: the
check answers `204` at once unless the project is protected or the deployment has a `.cq-rules`
marker, so sites with neither never reach the API. Otherwise the API's answer carries the redirect
(`403` + `X-Cq-Status`/`X-Cq-Location`, returned by `@cq_redirect`), the file to serve
(`X-Cq-Path`, used by `try_files $cq_path ...`; `/.cq-none` when no file answers) and the headers to
add (`X-Cq-H-<name>`, added by `/etc/nginx/snippets/cq-cloud-rule-headers.conf`, one line per name
of the fixed list: keep it in step with the API's list). A rule's `Cache-Control` replaces the
one-year default of hashed assets. Nothing is set up beyond the steps of "Password protection" above
(run the playbook again, reinstall `cq-site`, add the custom domains again); there is no new
environment variable. Until a custom domain's site is added again it keeps its old `try_files`, so
rules and headers don't apply to it (its protection does).

Check it on the server after those steps (replace the address of a test project that has a
deployment with `{"redirects":[{"source":"/old","destination":"/new"}],"headers":[{"source":"/*","headers":{"X-Frame-Options":"DENY"}}]}`):

```bash
sudo nginx -t
curl -sI https://<slug>.codeqlick.app/old | grep -iE '^(HTTP|location)'     # 308, Location: https://<slug>.codeqlick.app/new
curl -sI https://<slug>.codeqlick.app/ | grep -iE '^(HTTP|x-frame-options)' # 200, DENY
curl -sI https://<other-slug>.codeqlick.app/ | grep -ic x-frame-options     # a project without rules: 0
```

If you ever change `CLOUD_PROTECTION_KEY` in `.env`, run step 1 again so Nginx sends the new one,
and recreate the API. If the API is down, protected addresses answer 500 (never their files);
unprotected ones are unaffected.

### Buying a preview online (Stripe)

Requesters can buy their website from its preview (architecture 8.2, decision 20) for
`SITE_PRICE_CENTS` + `SITE_VAT_PERCENT` (200 € + 21 % IVA). It uses **Codeqlick's** Stripe account
(not CircleSfera's) and is off until `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` are set.
Stripe issues each sale's invoice; the API creates the tax rate "IVA 21 %" in Stripe on the first
purchase. To switch it on:

1. In Stripe's dashboard (live mode): the business details and tax ID (NIF) that go on invoices
   (Settings → Business → Public details, and Settings → Billing → Invoices: tax ID shown, invoice
   numbering), and **email finalized invoices to customers** (Settings → Billing → Customer
   emails), plus successful-payment receipts if wanted.
2. Settings → Payment methods: keep the methods you want in Checkout (card, Apple Pay, Link…).
3. Developers → Webhooks → Add endpoint: URL `https://api.codeqlick.com/v1/payments/stripe`,
   events `checkout.session.completed`, `checkout.session.async_payment_succeeded` and
   `checkout.session.expired`. Copy its signing secret (`whsec_…`).
4. Developers → API keys: the live secret key (`sk_live_…`).
5. Add them to `/srv/codeqlick/.env` and recreate the API (`docker compose -f
   docker-compose.prod.yml up -d api`, or deploy):

   ```bash
   STRIPE_SECRET_KEY=sk_live_…
   STRIPE_WEBHOOK_SECRET=whsec_…
   SITE_PRICE_CENTS=20000
   SITE_VAT_PERCENT=21
   ```

6. Rebuild the previews that are up (Admin → Vistas previas → each lead → "Reconstruir") so their
   bar offers the purchase; new ones get it on their own.

To try it locally with Codeqlick's test mode: put its test secret key (`sk_test_…`) in the root
`.env`, and forward the webhook with the Stripe CLI logged in to Codeqlick (`stripe login
--project-name codeqlick`): `stripe listen --project-name codeqlick --forward-to
localhost:4000/v1/payments/stripe`, whose `whsec_…` goes in the `.env` as `STRIPE_WEBHOOK_SECRET`.
Card `4242 4242 4242 4242`, any future date and CVC.

### The PRO plan (Stripe)

Teams pay PRO through a Stripe subscription (architecture 4.13 "Plans and billing", decision 46),
with the same account and keys as above. It is off until `STRIPE_CLOUD_PRO_PRICE_ID` is set too:

1. Product catalogue → Add product "Codeqlick PRO" (a product created as "Codeqlick Cloud PRO" can be renamed: nothing reads the name) with a **recurring monthly** price
   (before VAT: the API adds the "IVA" tax rate). Copy the price's id (`price_…`).
2. Settings → Billing → Customer portal: activate it, allow updating payment methods, viewing
   invoices and canceling **at the end of the period**.
3. The webhook endpoint of step 3 above also gets `customer.subscription.created`,
   `customer.subscription.updated`, `customer.subscription.deleted` and `invoice.payment_failed`.
4. `STRIPE_CLOUD_PRO_PRICE_ID=price_…` in `/srv/codeqlick/.env`, then recreate the API.

### Maintenance plan for managed sites (Stripe)

Clients subscribe to the maintenance plan of their website from the portal (architecture 8.2,
decision 110), with the same account, keys and webhook endpoint as above. It is off, and hidden
everywhere, until `STRIPE_MAINTENANCE_PRICE_ID` is set. The code never creates live Stripe objects;
the one manual step, in **live mode** of Codeqlick's account:

1. Product catalogue → Add product **"Mantenimiento web"** with a **recurring monthly** price of
   **19,00 EUR**, tax behaviour **exclusive** (the API adds the "IVA" tax rate). Copy the price's
   id (`price_…`).
2. The customer portal of the Cloud steps above (Settings → Billing → Customer portal) is the one
   it opens: card, invoices and cancelling **at the end of the period**. If it isn't active yet,
   activate it with those options. Don't allow switching to other products.
3. Webhook: no new events. The endpoint already sends `checkout.session.completed`,
   `customer.subscription.created`, `customer.subscription.updated`,
   `customer.subscription.deleted` and `invoice.payment_failed` (check they are all ticked).
4. In GitHub → Settings → Secrets and variables → Actions → Variables, set
   `STRIPE_MAINTENANCE_PRICE_ID` to `price_…` and run Actions → Deploy: the release writes it to `.env`.

### Menu's paid plan (Stripe)

The paid plan of Menu (architecture 4.20, 3e: 5 € a month + VAT, per account) can't be bought until
`STRIPE_MENU_PRICE_ID` is set (with the
keys above). Check in Admin -> Menus that no menu uses the link `plan`, which is the app's own
page. To switch the plan on, in **live mode** of Codeqlick's account:

1. Product catalogue -> Add product **"Codeqlick Menu"** with a **recurring monthly** price of
   **5,00 EUR**, tax behaviour **exclusive** (the API adds the "IVA" tax rate). Copy the price's
   id (`price_…`).
2. Customer portal: the one already set up (card, invoices, cancel at the end of the period). Don't
   allow switching to other products.
3. Webhook: no new endpoint or events. Check that the existing one still sends
   `checkout.session.completed`, `customer.subscription.created`,
   `customer.subscription.updated`, `customer.subscription.deleted` and `invoice.payment_failed`.
4. In GitHub → Settings → Secrets and variables → Actions → Variables, set
   `STRIPE_MENU_PRICE_ID` to `price_…` and run Actions → Deploy: the release writes it to `.env`.
5. Billing -> Subscriptions settings: after all retries of a failed payment fail, Stripe must cancel
   the subscription or mark it unpaid, not leave it past due (the terms say the plan ends). The
   setting is shared with Cloud PRO and the maintenance plan.

### Managed databases (cloud-pg)

Managed PostgreSQL for projects (architecture 4.13 "Databases", decision 47) runs, for now, on
this server in its own container, `cloud-pg` (not the platform's `db`), published on port 5432
with TLS only. It uses the hosting domain's wildcard certificate (`*.codeqlick.app`, from
`setup-cloud.sh`), so developers connect to `pg.codeqlick.app`, which the wildcard DNS record
already points here. To switch it on, as `cqadmin` in `/srv/codeqlick`:

1. Add `cloud-data` to the existing `COMPOSE_PROFILES` line of `.env` (one line only: Compose
   reads the last one, so a second line turns the other profiles off), e.g.
   `COMPOSE_PROFILES=turn,cloud-data`, and add (the password: `openssl rand -hex 32`):

   ```bash
   CLOUD_PG_PASSWORD=…
   CLOUD_PG_HOST=pg.codeqlick.app
   ```

2. `docker compose -f docker-compose.prod.yml up -d` (or deploy): it starts `cloud-pg` and
   `cloud-pg-backup` and gives the API the settings.
3. Check from outside, over IPv4 and over IPv6 (add `&hostaddr=<the server's IPv4>`, then
   `&hostaddr=<its IPv6>`, to each connection string):
   `psql "postgresql://cq_0000000000000000@pg.codeqlick.app:5432/cq_0000000000000000?sslmode=require"`
   must answer about the password (not time out); with `sslmode=disable` it must be refused; and
   `psql "postgresql://cqadmin@pg.codeqlick.app:5432/postgres?sslmode=require"`, like any role
   whose name isn't `cq_` + 16 hex, must answer `pg_hba.conf rejects connection` without asking
   for a password.

Port 5432 is public on purpose: it is the teams' service. Only their `cq_…` roles can sign in
from outside, over TLS, each to its own database. The administrator `cqadmin`, the only
superuser, is accepted only from `cloud-pg-admin`, an internal Docker network (`10.250.47.0/28`)
that only the API and `cloud-pg-backup` join (decision 150): Docker forwards the IPv6 port
through a proxy that connects from the bridge's gateway, so a rule for "any Docker address"
would let the internet in. If that subnet clashes with a network on the server, change it and
its gateway in `docker-compose.prod.yml` and `deploy/cloud-pg/pg_hba.conf` together.

Ports Docker publishes skip UFW, so `ss -ltnp` shows `docker-proxy` on `0.0.0.0:5432` and
`[::]:5432` and an outside port scan finds 5432 open: that is expected while `cloud-data` is on
(decision 153). What keeps it safe is `pg_hba.conf`, not the firewall: remote sign-ins only for
`cq_…` roles, only over TLS 1.2+, only with SCRAM, each to its own database; every other role,
`cqadmin` included, and every connection without TLS is refused before any password is asked,
and a connection that hasn't signed in is dropped after 10 s. A firewall allow-list can't be used
here, because teams connect from addresses nobody knows in advance; if the port ever has to be
narrowed, it is done at OVH's network firewall or with rules in Docker's `DOCKER-USER` chain,
never in UFW. The only way to take the databases off the internet is a tunnel or a private
network for teams, which would change the product (decision 47).

`cloud-pg` reads `deploy/cloud-pg/entrypoint.sh` and `pg_hba.conf` only when its container starts.
`deploy.sh` recreates it when they changed since its last release (their hash is kept in
`.deploy-state/cloud-pg.sha256`; deleting that file forces a recreate on the next release), then
prints `cloud-pg: authentication_timeout=…, pg_hba.conf errors=0` and fails the release if
cloud-pg isn't healthy (decision 154). Otherwise it is left running, so teams' connections drop
only when its configuration changes.

#### Rotating the administrator's password

`cqadmin`'s password (`CLOUD_PG_PASSWORD`) is made on the server and never leaves it: the value
stays in a shell variable, is never typed or shown, and reaches psql on its standard input in a
session with statement logging off. As `cqadmin` in `/srv/codeqlick`, paste the whole block, with
its parentheses: it takes the release lock, refuses to start during a backup and stops at the first
step that fails.

```bash
(
set -euo pipefail
exec 9>>/tmp/codeqlick-deploy.lock
flock --wait 1200 9
dc="docker compose -f docker-compose.prod.yml"
if $dc top cloud-pg-backup | grep '[p]g_dump'; then echo 'A backup is running: try later'; exit 1; fi
new=$(openssl rand -hex 32)
printf "SET log_statement = 'none'; SET log_min_duration_statement = -1; SET log_min_error_statement = panic; ALTER ROLE cqadmin PASSWORD '%s';\n" "$new" |
  $dc exec -T cloud-pg psql -X -q -v ON_ERROR_STOP=1 -U cqadmin -d postgres
tmp=$(mktemp .env.rotate.XXXXXX)
while IFS= read -r line || [ -n "$line" ]; do
  case "$line" in
    CLOUD_PG_PASSWORD=*) printf 'CLOUD_PG_PASSWORD=%s\n' "$new" ;;
    *) printf '%s\n' "$line" ;;
  esac
done < .env > "$tmp"
chmod 600 "$tmp"
mv "$tmp" .env
$dc up -d --no-deps --no-build --force-recreate --wait api cloud-pg-backup < /dev/null
$dc exec -T cloud-pg-backup psql -X -d postgres -c 'select 1' < /dev/null
echo 'Rotated and checked.'
)
```

It worked only if the last line is `Rotated and checked.` If it stops anywhere, fix the cause and
run it all again: cloud-pg's local socket needs no password. If it stopped between `ALTER ROLE` and
`mv`, the role has a password that is saved nowhere until then, and a `.env.rotate.*` file with a
copy of the secrets may remain: delete it. This block replaces a script and has only been tried with
stand-ins, not in production. cloud-pg keeps running, so teams' connections aren't dropped; its
container still carries the previous value, so the next deploy recreates it (their connections drop
for a few seconds).

Each project database is a database and a role `cq_<16 hex>`. Teams get them with the password
shown once. They are dumped daily to `backups/cloud-pg/` (7 days). To restore one:
`docker compose -f docker-compose.prod.yml exec -T cloud-pg pg_restore -U cqadmin --clean
--if-exists -d cq_… < backups/cloud-pg/cq_…-<date>.dump`.

### Object storage (Garage)

S3-compatible buckets for projects (architecture 4.13 "Object storage", decision 48) are served,
for now on this server, by [Garage](https://garagehq.deuxfleurs.fr/) in the `cloud-storage`
service (one node; data in the `cloud-storage-data` volume). Its S3 API is published at
`https://s3.codeqlick.app` by Nginx with the hosting wildcard certificate. To switch it on:

1. Make sure the one `COMPOSE_PROFILES` line of `/srv/codeqlick/.env` includes `cloud-data` (the
   same profile as the databases, e.g. `COMPOSE_PROFILES=turn,cloud-data`), and add (each secret:
   `openssl rand -hex 32`):

   ```bash
   CLOUD_STORAGE_RPC_SECRET=…
   CLOUD_STORAGE_ADMIN_TOKEN=…
   CLOUD_STORAGE_ENDPOINT=https://s3.codeqlick.app
   ```

2. `docker compose -f docker-compose.prod.yml up -d` (or deploy) as `cqadmin`.
3. `sudo sh deploy/production/run.sh` (check mode first) installs the Nginx site, because
   `CLOUD_STORAGE_ENDPOINT` is set, and reloads Nginx.
4. The API gives the node its layout the first time a bucket is made (`CLOUD_STORAGE_CAPACITY_GB`,
   100 by default). Check: `curl -sI https://s3.codeqlick.app` answers `403` from Garage.

Buckets have Garage quotas from the team's plan; keys reach one bucket each. Objects aren't
backed up yet: the console says so.

**Public read buckets** (architecture 4.13, decision 111) are served by Garage's website endpoint
(`[s3_web]` in `deploy/cloud-storage/garage.toml`, published on `127.0.0.1:3902`) at
`https://s3.codeqlick.app/_public/<bucket>/<key>`: same host and certificate, no DNS change. Once,
after the deploy that brings it:

1. The deploy recreates `cloud-storage` (its ports changed). If it didn't, as `cqadmin`:
   `docker compose -f docker-compose.prod.yml up -d cloud-storage`. Check:
   `curl -sI http://127.0.0.1:3902` answers from Garage.
2. `sudo sh deploy/production/run.sh`: it renders the S3 site with the new `/_public/` location
   and reloads Nginx.
3. Check: `curl -sI https://s3.codeqlick.app/_public/no-such-bucket/x` answers `404` from Garage,
   with `Content-Security-Policy: sandbox`.

Until step 2, turning a bucket public in the console works but its address answers S3's `403`.
CORS rules need nothing on the server: the API sets them through Garage's admin API.

### Publishing

```bash
deploy/sites/publish-site.sh peluqueria peluqueria.demo.codeqlick.com ../web-basica examples/peluqueria
deploy/sites/publish-site.sh peluqueria-marta peluqueriamarta.es ../peluqueria-marta
```

Each run is a release; to roll back, point `current` at an older folder in `releases/`. To take a
site down: `sudo cq-site remove <domain>` and delete its folder. On the server,
`sudo cq-site list` shows the published domains. Turn on the project's uptime monitoring and its
site form in the admin panel.
