# CLAUDE.md

Context for anyone working in this repository. Read `docs/architecture.md` before changing anything — it is the binding spec (structure, data model, auth, API contract v1, decisions).

## Project

Codeqlick is a software and web-app studio. Tagline: *Redefining information technology in society* (always in English, sentence case, never placed next to the logo).

This repo holds the whole platform. The 18+ apps were split off into a separate project (architecture 4.7, decisions 132–140) and are not part of Codeqlick: nothing of them belongs here.

The parts:

| Folder | What | Status |
|---|---|---|
| `codeqlick-backend/` | NestJS 12 (ESM) + Prisma 7.10 + PostgreSQL 18 REST API under `/v1` | Running; lint, typecheck, unit and e2e tests and build pass |
| `codeqlick-frontend/` | Next.js 16 + React 19 + next-intl (EN/ES) website, blog, portfolio, contact, client portal, admin panel | Running; all sections of architecture 6 exist; the landing follows the approved design ("Codeqlick Website" canvas); lint, typecheck, unit tests and build pass |
| `codeqlick-sites/` | Astro template of the basic websites (`web-basica`, demos in `examples/`) + `builder/`, the service that builds managed client sites | Running |
| `deploy/` + `docker-compose.prod.yml` | Production stack for the OVH VPS (Nginx sites, env template, runbook); `deploy/sites/` publishes static client sites; `deploy/runner/` installs the apps' machine with an Ansible playbook run on it by `run.sh` (architecture 8.5 slice 1, 8.6 part 3) | Deployed |
| `codeqlick-cli/` | The `codeqlick` command of Codeqlick Cloud (architecture 4.13): sign-in, projects, deployments and domains, and `codeqlick client` for client projects' repositories (briefs, draft updates and tasks, architecture 8.1); zero dependencies, published as `@codeqlick/cli` (tag `cli-v<version>` publishes it from CI) | Published |
| `codeqlick-builder/` | The build agent of Codeqlick Cloud (architecture 8.4): claims builds from the API, runs them in throwaway Docker containers sandboxed by gVisor (for now on the production VPS, behind a firewall that allows only the internet) and uploads the output; setup in `deploy/builder/` | Ready (GitHub App configured; the agent is installed with `deploy/builder/setup-builder.sh`) |
| `codeqlick-runner/` | The runner of the apps' machine (architecture 8.5, slice 2): starts, checks, routes and stops apps in containers under gVisor from the list the API gives it; Node 24 without dependencies, a systemd service installed by `deploy/runner/` (the Ansible part comes in its own change) | Built; its CI is `runner-agent.yml` |
| `codeqlick-docs/` | Cloud's public documentation, docs.codeqlick.com (architecture 4.13): Astro static site, EN/ES, built and hosted by Cloud itself | Ready (the CI workflow `docs.yml` checks it); live once the owner creates the Cloud project and the domain (`deploy/README.md`) |
| `docs/architecture.md` | Architecture and API contract | Source of truth |

## Non-negotiable rules

- **Exact dependency versions, no `^` or `~`.** Use the latest *stable* release. `.npmrc` has `save-exact=true`. Install with `npm install <pkg>@<exact-version>`.
- **TypeScript 7.0.2** in the API and the website (decision 19). TS 7.0 ships only the `tsc` executable, no programmatic API: the API builds and watches with `tsc` (no Nest CLI; `@nestjs/swagger`'s optional TS peer is overridden), and anything needing the API stays out until 7.1. The site template (`codeqlick-sites/web-basica`) keeps TypeScript 6.0.3 because `astro check` refuses 7.0. Prisma **7.10.1, not 8.x RC** (npm's `latest` tag points at the RC). Node **24 LTS**, so `@types/node` stays on 24.x.
- Backend is **ESM**: relative imports end in `.js`, use `import.meta.dirname`, no `require`.
- Backend validation uses **Zod 4 via NestJS 12 Standard Schema**: `@Body({ schema })` + global `StandardSchemaValidationPipe`. Not class-validator.
- Backend layers: controller → service → repository → PrismaService. Only repositories touch Prisma.
- Prisma 7: generator `prisma-client` with output `src/generated/prisma`, no `url` in `schema.prisma`, URL in `prisma.config.ts`, `PrismaClient` needs the `PrismaPg` adapter.
- Frontend: **BFF pattern** — the browser never calls the API; Server Components, Server Actions and `src/proxy.ts` call it server-side. Tokens live in httpOnly cookies `cq_at` / `cq_rt`.
- Next.js 16: middleware is **`src/proxy.ts`**, `params`/`searchParams` are Promises, `cookies()` is async, use `revalidatePath` (not `revalidateTag`), no `next lint` (we use oxlint).
- Styling: CSS Modules + brand tokens. No Tailwind or UI kits.
- Lint with oxlint, format with Prettier (`singleQuote`, `trailingComma: all`, `printWidth: 100`).
- **Document before implementing:** a feature's spec goes into `docs/architecture.md` and its row into the Notion roadmap before its code.
- Commits: Conventional Commits. Work on branches, open PRs to `main`.
- **No AI attribution** (decision 82): no `Co-Authored-By: Claude…` or `Claude-Session:` trailers, no "Generated with/by Claude Code" footers or session links in commits, pull requests or comments, and no `claude/…` branch names. Commit as the owner: `git config user.name EasyFeliu` and `git config user.email 216972881+EasyFeliu@users.noreply.github.com`. `.claude/settings.json` turns the footers off and the **Attribution** CI check blocks the merge otherwise.
- **No internal IDs in git or GitHub text** (owner, 16 Dec 2026): commit messages, branch names, pull request titles and descriptions carry no roadmap IDs (`CQP-…`), no decision numbers ("decision 157"), no references to other PRs by number and no Notion links; name things instead. The repo's squash merge uses the commits' messages as the body, so merge with a clean `--subject` and `--body`.

## Agent team

Development runs with an agent team defined in `.claude/`. Start a run with **`/next-feature`** (or `/next-feature <roadmap item>`): the main session acts as tech lead, takes the next item of the Notion **Platform Roadmap** and delegates to the specialists in `.claude/agents/`:

| Agent | Scope |
|---|---|
| `docs-writer` | Spec in `docs/architecture.md` before code; READMEs, CLAUDE.md and Notion after |
| `backend-dev` | `codeqlick-backend/` |
| `frontend-dev` | `codeqlick-frontend/` |
| `devops` | Compose, Nginx, `deploy/`, workflows |
| `qa` | Tests and quality gates |
| `reviewer` | Read-only review: security, correctness, repo rules |

Agents merge their own pull requests (owner, 11 Dec 2026): once every required check is green and every review thread is resolved, the agent merges it. Never push to `main`, never admin-merge or bypass a check. Merging deploys; the agent watches the deploy and verifies production afterwards, and runs the Deploy workflow by hand when the change triggers no CI.

## Brand

Fuchsia `#D9177E` (primary), fuchsia dark `#A80F5E`, fuchsia light `#FF7DBE`, ink `#14101F`, blush `#FCEAF3`, slate `#5C5768`. Fonts: Space Grotesk (display), IBM Plex Sans (body), JetBrains Mono (code/labels). Logo "Click Q": a ring (`circle cx=28 cy=28 r=18 stroke-width=8` in a 64×64 viewBox) whose tail is a cursor (`M36 36 L60 45 L49 48 L46 59 Z`) + the lowercase wordmark `codeqlick`.

Contact: hello@codeqlick.com · Social: facebook.com/Codeqlick, instagram.com/Codeqlick, x.com/Codeqlick

## Local setup

Everything runs in Docker with hot reload (source folders are bind-mounted):

```bash
docker compose up --build -d                    # web :3000 · api :4000 (/docs) · db :5432 · Mailpit :8025
docker compose exec api npx prisma db seed      # first time: admin@codeqlick.com / change-me-please-123
docker compose exec api npx prisma migrate dev  # after editing schema.prisma
```

Host ports can be overridden in a git-ignored root `.env` (`WEB_PORT`, `API_PORT`, `DB_PORT`, …).
Run checks with `npm run lint`, `npm run typecheck`, `npm test` in each app (host or
`docker compose exec`). Browser tests: `npm run test:e2e` in `codeqlick-frontend` against the
running dev stack (`E2E_BASE_URL=http://localhost:<WEB_PORT>`); they also run in CI. Run `next build` on the host, not inside the `web` dev container: that
container sets `NODE_ENV=development`, which breaks production builds.

## Next steps (in order)

1. **First basic-website clients.** Admin → Webs → "Nueva web básica" (or from a lead of `/basic-website/request`); the client then edits it from the portal and chooses their domain there. The menu or catalogue with QR is a paid extra, switched on in Admin → the project; the "Pedir cita" button is the client's own choice in their site editor (it links their Citas page).
2. **Case studies.** The three demo case studies are still drafts in `/es/admin`: replace them with real projects (or delete them) so `/work` shows more than one.

Client domains use OVH's API with the team's keys (in `/srv/codeqlick/.env`, restricted to the server's IP; setup in `deploy/README.md`).

Outgoing email in production goes through OVH's SMTP (`ssl0.ovh.net:465`) as `hello@codeqlick.com`; the settings live in `/srv/codeqlick/.env`. Every email is plain text plus branded HTML (`codeqlick-backend/src/modules/mail/email-layout.ts`).

## Production

Live at https://codeqlick.com and https://api.codeqlick.com on the OVH VPS (`/srv/codeqlick`, user `cqadmin`, web on `127.0.0.1:3010`, api on `127.0.0.1:4010`). To release: merge to `main`. The Images workflow builds, tests and publishes the three production images to `ghcr.io/codeqlick/` when a commit changes an image (tagged with the last commit that changed them, `deploy/image-paths`); once every gated workflow of the newest commit is green (`deploy/gate.sh`), the Deploy workflow runs `./deploy/deploy.sh --commit <that commit>` on the server (exactly the commit it checked; pulls the images, or builds them there when it can't; restarts and verifies; fails when the site isn't serving). `./deploy/deploy.sh --tag <commit>` goes back to an earlier release's images. Changes that trigger no CI (only docs or `deploy/` scripts) need the workflow run by hand, or `./deploy/deploy.sh` as `cqadmin`. `/srv/domfeliu` and `/srv/circlesfera*` belong to other projects — don't touch them. Details in `deploy/README.md`.
