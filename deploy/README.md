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
Calls use coturn, so it is set up first (above). **One command**, safe to run again:

```bash
cd /srv/codeqlick
sudo ./deploy/setup-meetings.sh
```

It creates the DNS record through OVH's API, sets `MEETINGS_URL` in `.env`, installs
`deploy/nginx/meetings.codeqlick.com.conf`, gets the certificate once the DNS answers, releases and
checks. Then open https://meetings.codeqlick.com, sign in, create a room and open its link on
another device (one on mobile data checks TURN).

### Web app subdomains (automatic)

Codeqlick's own web apps (the API's `WEBAPPS`, in `codeqlick-backend/src/common/webapps.ts`)
each live on `<app>.codeqlick.com`. After a one-time setup, a release publishes the subdomain of
any new app by itself: add the app to `WEBAPPS`, merge, done. One command, as a user with sudo:

```bash
cd /srv/codeqlick
sudo ./deploy/setup-webapps.sh
```

It installs `deploy/webapp-site.sh` as root at `/usr/local/sbin/codeqlick-webapp-site` and adds
`/etc/sudoers.d/codeqlick-webapps`, which lets the deploy user run that file (and nothing else)
with sudo. Then it publishes every app still missing. From then on, `deploy/deploy.sh` runs the
helper after each release for any app whose Nginx site has no certificate yet: it creates the DNS
`A` record through OVH's API (never changing an existing record that points elsewhere), writes the
Nginx site from its own template (pages to the web, `/ws` to the API's `/v1/<app>/ws`), and gets
the certificate once the DNS answers. A failure there never fails the release; the next one tries
again. Run `setup-webapps.sh` again after changing `webapp-site.sh`, since the installed copy is
root's. An app that needs its own settings (keys, secrets) still gets them in `.env`.

**Menu (menu.codeqlick.com, architecture 4.20):** nothing to install. `menu` in `WEBAPPS` makes the
release publish the subdomain (DNS record, Nginx site, certificate). Its only setting is the
optional `MENU_URL` (default `https://menu.codeqlick.com`; no secret). If the DNS step fails for
lack of OVH keys, add the `A` record `menu.codeqlick.com` -> `SITES_SERVER_IP` by hand and, as a
user with sudo, run `sudo codeqlick-webapp-site menu`. Check it with the header loop under
"Security headers"; the menu's pages are `https://menu.codeqlick.com/<slug>`.

### Account site (account.codeqlick.com, decision 108)

Signing in, signing up and every account setting live on `account.codeqlick.com`; every other
host gets its session from it by single sign-on (architecture 4.3 and 6.5). It is published by the
same helper as the apps' subdomains (`codeqlick-webapp-site account`: DNS record, an Nginx site
that sends every address to the website, without the apps' `/ws`, and the certificate), and
`deploy/deploy.sh` runs it after each release while the site has no certificate. **One manual step
when the release that brings it is merged** (it reinstalls the helper, whose installed copy is
root's, and publishes the site at once instead of waiting for the next release):

```bash
cd /srv/codeqlick
git pull
sudo ./deploy/setup-account-site.sh
```

It is idempotent: it keeps an existing Nginx site (with a dated copy), checks `nginx -t`, and asks
certbot only when there is no certificate yet. Until the site answers, signing in anywhere sends
people to a host that isn't there, so run it right after the deploy. No variable is needed: the
API's `ACCOUNT_URL` defaults to `SITE_URL` with `account.`, and the website derives the account host
from the request's host. Staging has no account host and sets `ACCOUNT_SSO=false` for its website.

### Status site (status.codeqlick.com, decision 151)

`status.codeqlick.com` is the public status page of the Codeqlick team (architecture 4.13
"Platform status page" and 6.5.1). It is published like the account site: `codeqlick-webapp-site
status` (DNS record through OVH, an Nginx site that sends every address to the website, the
certificate), which `deploy/deploy.sh` also runs after each release while the site has no
certificate, but only once the installed helper knows `status`; until then it logs
`status.codeqlick.com waits for: sudo ./deploy/setup-status-site.sh` and goes on. **One manual step
when that release is merged**:

```bash
cd /srv/codeqlick
git pull
sudo ./deploy/setup-status-site.sh
```

It is idempotent, like the account one. It reinstalls the helper, publishes the site and, if an older
helper published it before this step, removes the leftover `location = /ws` block (proxying
`/v1/status/ws`) that helper wrote, checking `nginx -t` first and putting the backup back if Nginx
refuses the result. The account site may carry the same
leftover from decision 108's rollout: check with
`grep -n '/ws' /etc/nginx/sites-available/account.codeqlick.com.conf`; if it shows a `location = /ws`
block (proxying `/v1/account/ws`), delete those lines, then `sudo nginx -t && sudo systemctl reload nginx`
(`sudo ./deploy/setup-account-site.sh` does not clean it). No variable is needed: the page is the team whose id is
`CLOUD_PLATFORM_TEAM_ID` (already in `.env`, see "Custom domains"). Only production publishes it;
staging does not.

Until the page has content it answers `404`. In the Codeqlick team's console on
https://codeqlick.com/en/console (no code, once):

1. Create the monitors: `https://codeqlick.com` (Website), `https://api.codeqlick.com/v1/health`
   (API), `https://codeqlick.com/en/console` (Cloud console, which redirects to sign-in), `https://account.codeqlick.com`
   (Account), `https://meetings.codeqlick.com` (Meetings), `https://menu.codeqlick.com` (Menu),
   `https://docs.codeqlick.com` (Documentation) and one address of a project served by Cloud's
   hosting (Cloud hosting).
2. In the team's status page: add them in that order with those public names, set the title and
   intro, enable the page and, if wanted, email subscriptions.
3. Check https://status.codeqlick.com/en and /es.

### Retiring the 18+ app hosts (architecture 4.7, decisions 138-140)

The 18+ apps left Codeqlick for their own project, which has its own repository, API, database,
hosts and deploy, and starts from scratch: no data is copied. Codeqlick keeps nothing of them. The
old hosts `cruising.codeqlick.com`, `swipe.codeqlick.com` and `videochat.codeqlick.com` are **not**
redirected: they answer `410 Gone` until their DNS records are removed. Nginx's `*.neoqlick.com`
sites belong to the other project's deploy and are not touched here.

1. **Merge and release** the pull request that removes the apps. Its migration
   (`remove_neoqlick`) deletes the accounts of the old `NEOQLICK` user base and every table of the
   18+ apps; take a backup first (`backups/` holds the nightly dump).
2. **Retire the hosts**, from `/srv/codeqlick` with sudo. The default is a dry run that says what
   it would do:

   ```bash
   sudo ./deploy/retire-app-hosts.sh            # dry run
   sudo ./deploy/retire-app-hosts.sh --apply
   ```

   It replaces the three Nginx sites by ones that answer 410 over HTTP and, with the existing
   certificate, over HTTPS (the certificates are kept until they expire and are not renewed; the
   old sites stay next to them as `<site>.retired-<date>`), moves coturn's name in `TURN_URLS` off
   a retired host if it was there (to `meetings.codeqlick.com`), and deletes the three `A` records
   through OVH's API from inside the API container. If OVH refuses (the keys lack the right to
   delete records), delete them in OVH's manager.
3. **Delete the data volumes** once the release is in and Neoqlick's own project is running. The
   scripts never delete data:

   ```bash
   docker volume ls | grep -E 'swipe-data|cruising-data'
   docker volume rm codeqlick-prod_swipe-data codeqlick-prod_cruising-data
   ```

4. **Clean `/srv/codeqlick/.env`** of what nothing reads any more: `ADULT_BAN_HASH_KEY`,
   `VIDEOCHAT_*`, `VAPID_*`, every `*_NEOQLICK` and `NEOQLICK_*` variable. Remove the GitHub
   Actions secrets `TURNSTILE_SITE_KEY_NEOQLICK` and `TURNSTILE_SECRET_KEY_NEOQLICK` too.

Check that the old hosts are gone and Meetings still works:

```bash
for a in cruising swipe videochat; do curl -sI "https://$a.codeqlick.com/" | head -n 1; done   # 410
curl -sI https://codeqlick.com/en/apps | head -n 1                                              # 200
```

Then open a meeting from two devices (one on mobile data checks the TURN relay).

## Updating

```bash
cd /srv/codeqlick
./deploy/deploy.sh
```

The script pulls `main`, builds the images while the old containers keep serving, restarts the
stack and waits until every service is healthy and the site and the API answer. If they don't, it
starts the stack once more (Docker can fail to replace a container, which leaves `api` and `web`
stopped) and checks again. It exits with an error, printing the container status and the last
logs, when the release still isn't serving. Expect a few seconds of downtime while `api` and `web`
restart. `./deploy/deploy.sh --no-pull` rebuilds and restarts the current checkout.

### Automatic deploys

Merging to `main` releases on its own: when every CI run of that commit (Backend, Frontend, E2E,
Sites, Security; only those its changes trigger) passes, `.github/workflows/deploy.yml` connects as
the deploy user and runs `deploy/ci-deploy.sh`, which takes a lock (one release at a time) and runs `deploy/deploy.sh`; then it checks the public
site and API. A failed CI run means no release. Changes that trigger none of the release's CI (only `deploy/` or docs;
a push touching `deploy/` runs only Scripts and Attribution)
aren't released: run the workflow by hand (Actions → Deploy → Run workflow) or deploy as above.

Every pull request also runs the **Scripts** workflow (`.github/workflows/scripts.yml`, job `Shell scripts`): `sh -n` or `bash -n` on every shell script by its shebang, then ShellCheck at a pinned version (severity `info`). It is a required check but not part of the release's gate. A new script is covered with no change; an exception is only an inline `# shellcheck disable=SCxxxx` with its reason in the line above.

Two merges in a row: CI on `main` cancels the older commit's runs when the newer push starts the
same workflows. The older commit's Deploy then ends green with the notice "Superseded by `<sha>`"
and releases nothing; the newer commit, which includes its changes, deploys once all its own runs
pass. A cancelled run only counts as superseded when the same workflow has a newer run for a push
to `main` on a commit that descends from it (checked through GitHub's API), so the cancelled code
was tested again. A run cancelled by hand with no newer run, or one that isn't a push, turns
Deploy red when that commit's Deploy checks it. A run that failed or timed out is red itself and
nothing of that commit is released.

How it is wired:

- A dedicated SSH key (comment `github-actions-deploy@codeqlick`). Its public half is in
  `~cqadmin/.ssh/authorized_keys`, pinned to the release:
  `command="/srv/codeqlick/deploy/ci-deploy.sh",no-port-forwarding,no-X11-forwarding,no-agent-forwarding,no-pty`.
  Whatever command the client sends, that key can only run what `ci-deploy.sh` offers: a release,
  staging, or the rotation of cloud-pg's administrator password (decision 155, below).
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
(DMARC). `deploy/check-email-dns.sh` reads the public records with `dig` and prints what is
there, what is missing and the exact records to add; it changes nothing (the zone is edited in
OVH's manager, Web Cloud → Domains → codeqlick.com → DNS zone):

```bash
./deploy/check-email-dns.sh                       # codeqlick.com, OVH's DKIM selectors
./deploy/check-email-dns.sh example.org sel1 sel2 # another domain and its selectors
```

What it expects: one SPF record with `include:mx.ovh.com` ending in `~all` or `-all` and at most
10 DNS lookups; a DKIM key on `ovhmo-selector-1._domainkey` and `ovhmo-selector-2._domainkey`
(OVH adds both CNAMEs when DKIM is turned on for the domain, Web Cloud → Emails → DKIM); and a
DMARC record on `_dmarc` at `p=quarantine` (or `p=reject`) with `rua=` for the daily reports.
Raise DMARC from `p=none` to `p=quarantine` only after the reports show OVH's mail passing.
It exits 1 while something needs a look, so it can run from a cron job or CI.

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
deploy again (the pages are rebuilt with the tracker).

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

A machine of its own will run the team's apps in sandboxes. This slice only installs and proves
the machine: Docker, gVisor, a firewall, disk quotas, Caddy and a WireGuard tunnel to this VPS.
There is no runner yet. Nothing here changes the production stack or the other projects; the
VPS's end of the tunnel (step 2) only adds firewall rules that match the `wg0` interface.

**What to order** (only when you are ready to install it): an OVH VPS with **Ubuntu 24.04**,
**x86-64**, about 4 vCPU and 8 GB, in the same region as this VPS, with your SSH key. Never run
this on the production VPS (the script refuses). Write down its public IPv4 address.

All steps use `sudo`. `<VPS-IP>` is this VPS's public IPv4 address, `<APPS-IP>` the new machine's.

1. **On the new machine**: install everything and get its public key.

   ```bash
   sudo git clone https://github.com/Codeqlick/Codeqlick.git /opt/codeqlick-runner
   sudo sh /opt/codeqlick-runner/deploy/runner/setup-runner.sh --vps-ip <VPS-IP>
   ```

   It takes a few minutes and ends with a block of local checks (all PASS, "PARTIAL" because the
   tunnel isn't there yet) and a line with **its public key**. Only SSH and WireGuard (from this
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
   sudo sh /opt/codeqlick-runner/deploy/runner/setup-runner.sh --vps-ip <VPS-IP> --vps-public-key <key from step 2>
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

What only the real machines prove: the firewall and the quota are tested here with throwaway
network namespaces and an XFS image, never with Docker or gVisor, and the reboot and Docker-restart
behaviour of the units needs the real systemd. If a line fails, read it: it says what it wanted and
what it got.

**The pieces.** Versions and checksums are pinned at the top of `setup-runner.sh` (Docker and
containerd from Docker's signed repository, gVisor from its release bucket with SHA-512, Caddy with
SHA-256); Docker, containerd and Caddy are held with `apt-mark`, so raise the pins by hand for
security updates and re-run `setup-runner.sh` (it is safe to re-run). `codeqlick-runner-firewall`
(unit `codeqlick-runner-firewall.service`, before Docker and after each Docker restart),
`codeqlick-runner-quota set <folder> <id> <MB>` (XFS project quotas, mounted at
`/var/lib/codeqlick-runner` from `/var/lib/codeqlick-runner.img`), Caddy on `10.77.0.2:8080` only,
and `/etc/codeqlick-runner/runner.env` (no secrets). The size of the disk image is fixed when it
is created (`--disk-gb`; the default is 60% of the free space, reserved at once).

**Updating** (new pins, a new version of the scripts): on the new machine `sudo git -C /opt/codeqlick-runner pull`, then run `setup-runner.sh` again with the same options (it keeps the peer, upgrades Docker, containerd, gVisor and Caddy to the pins, and stops if an installed version is newer than its pin unless you pass `--allow-downgrade`). On this VPS the scripts come with the deploy; run `vps-tunnel.sh install` again with the same arguments to renew the guard.

**Do not disable IPv6 in the kernel** with the kernel parameter `ipv6.disable=1` on the new machine: the firewall also fills the IPv6 chains, its script may then fail, and Docker, which refuses to start without it, stops with it. (`net.ipv6.conf.all.disable_ipv6=1` works.)

**How to undo.**

- On this VPS: `sudo sh /srv/codeqlick/deploy/runner/vps-tunnel.sh remove` stops `wg0`, removes the
  guard rules, the units and the configuration (the private key stays unless you add `--purge-key`);
  `iptables-save` is then what it was before. Nothing else here was touched, so there is nothing
  else to undo.
- On the new machine: nothing depends on it yet; cancel the VPS in OVH's panel, or re-run the
  scripts. `sudo systemctl disable --now wg-quick@wg0 caddy` takes the tunnel and Caddy down.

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

## Other domains of the brand

Domains registered only to protect the brand (e.g. `codeqlick.es`) send every visit to
https://codeqlick.com with a permanent redirect that keeps the path. Once the domain is
registered at OVH with the team's account:

```bash
cd /srv/codeqlick && sudo ./deploy/setup-redirect.sh codeqlick.es
```

It points `@` and `www` at the server through OVH's API (replacing OVH's parking records; MX and
the rest stay), adds the Nginx site `redirect-<domain>.conf` and gets the certificate for both
names. Safe to run again; if the names don't resolve here yet, run it again a few minutes later.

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
   docker compose -f docker-compose.prod.yml up -d api
   ```

   It adds the `@` and `*` A records, creates the folders (owned by the API container's user,
   1000:1000) and their pages, gets the wildcard certificate through OVH's DNS
   (`python3-certbot-dns-ovh`; renewed by certbot's timer), installs the Nginx site, lets the API's
   site take 50 MB deployments, and saves `CLOUD_HOSTING_DOMAIN` in `.env`. Safe to run again.

   Run `sudo ./deploy/setup-cloud.sh <domain>` again whenever
   `deploy/nginx/cloud-hosting.conf.template`, `cloud-protection.conf` or `cloud-rule-headers.conf`
   changes: a normal deploy does not touch that Nginx
   site. The script re-renders it, checks it with `nginx -t` (restoring the previous site if it
   fails) and reloads Nginx; every other step skips what is already done. The branch addresses
   (`<project>--b-<branch>.<domain>`) changed the template, so run it once after that release is
   merged, or those addresses won't resolve.

   The pages visitors see on a hosted address (`deploy/cloud/pages`: nothing published, not found,
   suspended) are copied to `/srv/codeqlick/cloud/pages` by this script, and by nothing else: a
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

1. Run the setup again (the same domain). It creates `CLOUD_PROTECTION_KEY` in `.env` when it is
   missing, writes it for Nginx in `/etc/nginx/cq-cloud-protection-key.conf` (root, 600), installs
   the snippet as `/etc/nginx/snippets/cq-cloud-protection.conf` and the headers of `codeqlick.json`
   rules as `/etc/nginx/snippets/cq-cloud-rule-headers.conf`, creates `cloud/protect/` and the
   cache `/var/cache/nginx/cq-protect`, renders the hosting site again, makes the API's site answer
   404 for `/v1/cloud/protection/` and `/v1/cloud/edge/` and reloads Nginx. It stops if this Nginx lacks
   `ngx_http_auth_request_module` (Ubuntu's package has it: `nginx -V 2>&1 | grep -o auth_request`).

   ```bash
   cd /srv/codeqlick && sudo ./deploy/setup-cloud.sh codeqlick.app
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
run `cd /srv/codeqlick && sudo ./deploy/setup-cloud.sh codeqlick.app` (the same domain as above): it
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
(run `setup-cloud.sh` again, reinstall `cq-site`, add the custom domains again); there is no new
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

`cqadmin`'s password (`CLOUD_PG_PASSWORD`) is rotated by a workflow, so the new value is made on
the server and never leaves it (decision 155): **Actions → "Ops: rotate cloud-pg password" → Run
workflow**, first with mode `check`, then with `rotate`. It connects with the deploy key (above)
and runs `deploy/rotate-cloud-pg-password.sh` as `cqadmin` in `/srv/codeqlick`; the same script
can be run there by hand (`check` or `rotate`). It has its own concurrency group (sharing
Deploy's would let it cancel a pending release); a release and a rotation still never overlap,
because both take the release lock on the server. The workflow is green only when the script's
last line is `==> cloud-pg password: check ok, ready to rotate` or `==> cloud-pg password: rotated
and verified`. Run it only once its change is on the server: an older `ci-deploy.sh` takes an
unknown command as a release (the workflow then fails, saying so).

- `check` changes nothing and prints facts: whether cloud-pg, the API and `cloud-pg-backup` are
  running and healthy, whether a backup is running, which services of `docker-compose.prod.yml`
  use the variable, whether `.env` has it (never its value), `.env`'s mode and owner, how many
  other `.env.*` files there are, cloud-pg's logging settings, and whether the value in `.env`
  signs in and is the one each container holds. It fails when something would block a rotation.
- `rotate` runs detached from the session that started it (its own session, output appended to
  `.deploy-state/rotate-cloud-pg-password.log`, mode 600, no values; the caller follows that log
  and gets its exit status), so a dropped SSH connection or a cancelled workflow never stops it
  halfway; the log says how it ended. It takes the release lock, waits up to 10 minutes for a
  running backup (pg_dump in `cloud-pg-backup`) and refuses, changing nothing, if one still runs,
  makes 64 hexadecimal characters with `openssl rand`, prepares the new `.env` beside the old one
  (same mode, unless that was more open than 640: then 600, and it says so; a last line without
  a newline stays so), sets the password over cloud-pg's local socket with psql reading the SQL
  from its standard input in a session that first turns `log_statement`,
  `log_min_duration_statement` and `log_min_error_statement` off, renames the new `.env` over the
  old one (no copy left), recreates only the API and `cloud-pg-backup` (a few seconds;
  `docker compose up -d --no-deps --no-build --force-recreate`), waits for them, and checks that
  `cloud-pg-backup` signs in with its own environment, that both containers hold the new value
  and that the previous one is refused. The value only ever sits in a shell variable: never on a
  command line, in a file other than `.env`, in the PostgreSQL log or in the output; psql's
  messages are never shown, since they can quote the statement.
- cloud-pg itself keeps running, so teams' connections aren't dropped: `POSTGRES_PASSWORD` only
  counts when its volume is first made. Its container still carries the previous value, which
  Compose sees as a changed definition, so **the next deploy recreates cloud-pg** (teams'
  connections drop for a few seconds then).
- If a step after the password changed fails, the script says what state cloud-pg, `.env` and
  the services are in. Before `.env` is replaced it puts `.env`'s value back on the role (any
  value: quotes are escaped), also if the run ends there for any other reason; interrupts are
  ignored in that stretch. After it, running `rotate` again finishes it from any state, since the
  local socket needs no password. For tests only,
  `ROTATE_TEST_FAIL_AT=after-alter|verifier-after-alter|after-env-prepared|after-env` makes it
  fail at that step and `ROTATE_DUMP_WAIT_SECONDS` shortens the wait for a backup.

By hand, if the script can't run (as `cqadmin` in `/srv/codeqlick`; the value stays in a shell
variable and is never typed or shown):

```bash
new=$(openssl rand -hex 32)
printf "SET log_statement = 'none'; SET log_min_error_statement = panic; ALTER ROLE cqadmin PASSWORD '%s';\n" "$new" |
  docker compose -f docker-compose.prod.yml exec -T cloud-pg psql -X -q -v ON_ERROR_STOP=1 -U cqadmin -d postgres
tmp=$(mktemp .env.rotate.XXXXXX)
while IFS= read -r line || [ -n "$line" ]; do
  case "$line" in
    CLOUD_PG_PASSWORD=*) printf 'CLOUD_PG_PASSWORD=%s\n' "$new" ;;
    *) printf '%s\n' "$line" ;;
  esac
done < .env > "$tmp" && chmod 600 "$tmp" && mv "$tmp" .env
unset new tmp line
docker compose -f docker-compose.prod.yml up -d --no-deps --no-build --force-recreate api cloud-pg-backup
```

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
3. `sudo ./deploy/setup-storage.sh` installs the Nginx site and reloads Nginx.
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
2. `sudo ./deploy/setup-storage.sh` again (idempotent): it renders the S3 site with the new
   `/_public/` location and reloads Nginx.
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
