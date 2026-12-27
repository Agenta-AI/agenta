# Railway OSS Deployment (Programmatic)

This directory serves two consumers:

1. **PR preview environments** — CI creates one Railway environment per PR by
   cloning a template environment (see
   [PR preview environments](#pr-preview-environments-ci)).
2. **Self-hosting** — a CLI-first bootstrap path for deploying Agenta OSS on
   your own Railway project with minimal manual steps (see
   [Self-hosting / standalone deployment](#self-hosting--standalone-deployment)).

By default, the Railway scripts resolve the infra image tags for `postgres`,
`redis`, and `supertokens` from
`hosting/docker-compose/oss/docker-compose.gh.yml`. Override that source with
`RAILWAY_SOURCE_COMPOSE_FILE` if Railway should follow a different compose
baseline.

## Goals

- Deploy quickly using existing public images for Agenta core services.
- Keep deployment scriptable and repeatable.
- Use a single public gateway domain with path routing:
  - `/` and `/m/*` -> web-mobile (no prefix strip: the app is built with basePath `/m`;
    it redirects `/` to `/m` and old desktop URLs to their `/m` pages)
  - `/api/` -> api
  - `/services/` -> services

## Layout

- `gateway/` - lightweight Nginx gateway image for Railway
- `api/` - api wrapper image with explicit gunicorn command
- `services/` - services wrapper image with explicit gunicorn command
- `runner/` - agent runner image
- `redis/` - redis wrapper to ensure volume permissions are writable
- `worker-streams/` - list-parameterized worker image for stream consumers (tracing, events, records)
- `worker-queues/` - list-parameterized worker image for taskiq queue consumers (webhooks, triggers, interactions, evaluations)
- `cron/` - cron service image
- `alembic/` - migration runner image
- `web-mobile/` - web app wrapper image
- `images/` - prebuilt wrapper image sources (`gateway`, `redis`, `seaweedfs`) pushed to GHCR for preview environments
- `scripts/bootstrap.sh` - create project, environment, and services
- `scripts/configure.sh` - set variables and start commands
- `scripts/deploy-gateway.sh` - deploy gateway image from local Dockerfile
- `scripts/smoke.sh` - quick health checks
- `scripts/upgrade.sh` - run full in-place upgrade flow
- `scripts/build-and-push-images.sh` - build local `api/web-mobile/services/runner` images and push them to the `agenta-preview-*` packages (tags `latest` and `v*` are refused)
- `scripts/deploy-from-images.sh` - deploy Railway services from explicit image tags
- `scripts/preview-clone-create.sh` - create or update a PR preview environment (issue #5650)
- `scripts/preview-clone-destroy.sh` - delete a PR preview environment (plus `--stale-hours` sweep)
- `template/` - the preview template environment as code (definition, converge tool, GraphQL client)

## PR preview environments (CI)

The API of a preview listens on the private port (`8001`) too, and `cron` calls it there
with the preview's own `AGENTA_MAINTENANCE_KEY`. The test runners reach a preview only
through its public address. So the CI workflows set `RAILWAY_PREVIEW_TEST_STACK=true` and
`AGENTA_ADMIN_KEY`. The script then gives that key to the `api` service and turns on
`AGENTA_TEST_STACK_ENABLED` and `AGENTA_API_PRIVATE_ROUTES_ON_PUBLIC_PORT_ENABLED`, which
serve the private routes on the public port. Without the switch, the script ignores
`AGENTA_ADMIN_KEY`, gives the preview a random admin key and leaves both settings off. The
API refuses to start with public access enabled if the marker is missing or Stripe uses a
live key. Keep both settings off in production.

A PR preview is one Railway **environment** cloned from a pre-built template
environment inside a single shared project (about 70 API calls for a new
preview, about 55 of them for its variables; the script prints its count as `api_calls`;
design: issue #5650). The template itself is code:
`template/template.json`, converged by `template/apply.sh` and guarded by the
daily drift workflow (47). See `template/README.md` for the template
change-management protocol.

### The flow

1. **Automatic tests (workflow 14)** resolve the PR head and build pinned images
   through workflow 42 before allocating Railway infrastructure.
2. **Lifecycle (workflow 49)** serializes mutations per PR and calls
   `scripts/preview_lifecycle.py`. The controller records ownership, invokes the
   existing clone/create/readiness script, and publishes the URL and revision.
3. **Tests (workflow 44)** run against the ready preview. The finalizer deletes
   the complete environment after all dependent tests terminate, unless an
   unexpired manual review request still needs it. Failed tests remain failed.
4. **Independent cleanup (workflow 45)** runs every five minutes and on workflow
   completion, always with code from main. A closed or draft PR is cleaned by the
   next sweep. It handles missed finalizers,
   deadlines and cancellation, and verifies environment absence after deletion.
   Legacy previews and abandoned acceptance environments retain a six-hour fallback.

### Request a manual preview

Post exactly `/preview` as a new comment on an open, non-draft PR from this
repository. Your current repository permission must be write, maintain or admin.
Edited comments, bot comments, ordinary issues and fork PRs do not start previews.

The bot shows the URL, exact commit and UTC expiry. The preview lasts one hour
from readiness. Repeating the command does not extend that hour. After expiry,
post a new command to create another preview. If CI is already using the ready
exact revision, the command adds manual review time to that environment.

A newer CI revision supersedes the previous deployment. Preview data is disposable.
The next successful sweep enforces expiry; GitHub delays and Railway outages can
extend actual runtime. This is not an exact timer or a monetary cap. Retained
storage, the shared template, production and subscription fees remain separate costs.

Do not edit or delete the bot's machine-readable state block. A corrupt or duplicate
record fails closed for maintainer inspection. Do not call create/destroy scripts
against a managed `pr-<number>` while its controller or tests are active.

For rollback, disable new starts first. Keep workflow 45 running until all controlled
previews are absent; removing cleanup first can strand billable environments.

Everything is pure GraphQL through `template/lib-graphql.sh`; the Railway CLI
is not involved.

Two traps the scripts are built around (proven live in
`docs/design/railway-preview-clone-spike/findings.md`): the template's app
tags must stay disjoint from PR tags because `environmentPatchCommit`
silently no-ops on an unchanged config (services whose image already matches
are deployed explicitly instead, and `latest` is refused outright), and a
single Postgres first-deploy timeout in a fresh clone is transient (the
script retries that deploy exactly once).

### Configuration

The template location is config-driven so a future template project move
needs no code change. Two GitHub repo variables, read by workflows 45/49
and exported to the scripts:

- `RAILWAY_TEMPLATE_PROJECT` — template project name (fallback:
  `agenta-oss-clone-spike`, which is also the scripts' own default).
- `RAILWAY_TEMPLATE_ENV` — template environment name (fallback:
  `pr-template`, also the scripts' default).

Lifecycle duration variables accept integers from 1 to 240 minutes:

- `RAILWAY_MANUAL_PREVIEW_MINUTES`: default 60 from readiness.
- `RAILWAY_PREVIEW_STARTUP_MINUTES`: default 30 from provisioning start.
- `RAILWAY_CI_PREVIEW_MAX_MINUTES`: default 120 from provisioning start.

Each accepted request snapshots these values. Configuration changes do not renew
an existing preview. Builds before provisioning do not consume review time.

Other knobs:

- `RAILWAY_PREVIEW_ENV_NAME` — override the per-PR environment name (test
  cycles use `pr-clone-*` names).
- Auth is an **account** or **workspace** token exported as `RAILWAY_API_TOKEN` (never
  `RAILWAY_TOKEN` — the Railway CLI treats that name as project-scoped).

### Evidence

Workflow 50 runs offline lifecycle and provider-boundary tests on relevant PRs.
Run them locally with:

```sh
python3 -m unittest discover -s hosting/railway/oss/scripts -p 'test_preview*.py' -v
```

Workflow 48 (`48-railway-clone-preview-test.yml`) is opt-in real-provider acceptance.
Its default mode runs consecutive full clone cycles. With `lifecycle_pr`,
`comment_id` and the exact successful workflow-14 `patch_tag`, it replays a real
human `/preview` comment through the handler, creates an isolated proof environment,
tests accelerated expiry and finalization, verifies deletion, and uploads a JSON
report. It does not touch the PR's CI environment or wait for web tests.

GitHub registers new comment and scheduled workflows only from the default branch.
Pre-merge acceptance verifies the handler and provider effects; check one native
`/preview` comment after merge to verify event registration.

## Prebuilt Wrapper Images (Preview Environments)

Preview environments consume `gateway`, `redis`, and `seaweedfs` as plain
registry images instead of `railway up` uploads, because upload-built sources
do not survive Railway environment cloning.

- Sources live in `images/{gateway,redis,seaweedfs}/` (Dockerfile plus config
  or entrypoint files). They must stay byte-faithful to what the standalone
  deploy path ships: the `render_redis_wrapper()` and
  `render_seaweedfs_wrapper()` heredocs in `scripts/deploy-from-images.sh`,
  and the `gateway/` directory that `scripts/deploy-gateway.sh` uploads.
- `images/verify-wrappers.sh` enforces that byte-faithfulness (it regenerates
  the deploy-time content from `deploy-from-images.sh` itself) and runs as the
  first step of the CI job, so drift between the two paths fails the build.
  If the compose baseline moves the Redis image, or the `SEAWEEDFS_IMAGE`
  default changes, bump the matching `FROM` pin in `images/*/Dockerfile`.
- CI (the `wrapper-images` job in `.github/workflows/42-railway-build.yml`)
  builds `ghcr.io/agenta-ai/agenta-preview-{gateway,redis,seaweedfs}` for
  `linux/amd64`.
- Tags are content-addressed, never `latest`: `images/compute-tag.sh <dir>`
  prints `content-<12 hex>` from a deterministic hash of the directory
  content. A job with a read-only token runs the repository scripts and
  passes on only the tags; the job that pushes checks each tag against a
  fixed pattern and runs no repository script. Only a run of workflow 42
  started by hand on `main` pushes the content tag. Every other run pushes
  the wrapper images only under the run's image tag (`pr-<number>-<sha>` or
  `manual-<sha>`). Each run prints the digest it pushed. Railway's
  `environmentPatchCommit` no-ops when a patched tag equals the template's,
  which is why unique, disjoint tags matter.
- The template pins one content tag per wrapper service
  (`gateway_tag`/`redis_tag`/`seaweedfs_tag` in `template/template.json`).
  When a wrapper source changes, regenerate and re-pin — see "Regenerating
  wrapper content tags" in `template/README.md`.

Build locally:

```bash
./hosting/railway/oss/images/verify-wrappers.sh

TAG="$(./hosting/railway/oss/images/compute-tag.sh hosting/railway/oss/images/gateway)"
docker build -t "ghcr.io/agenta-ai/agenta-preview-gateway:${TAG}" hosting/railway/oss/images/gateway
```

The first CI push creates each `agenta-preview-*` GHCR package as private;
make it public once (like the other preview packages) if clone environments
should pull without registry credentials.

## Self-hosting / standalone deployment

Everything below deploys or maintains a standalone Agenta instance in a
Railway project you own, using the Railway CLI. These scripts are independent
of the PR preview flow above (the previews reuse only their wrapper-image
content, kept in lockstep by `images/verify-wrappers.sh`).

### Prerequisites

1. Railway CLI installed (`railway --version`)
2. `jq` installed
3. Valid `RAILWAY_API_TOKEN` in your shell (account token from https://railway.com/account/tokens)
4. For Railway UI template export, set a gateway image (`AGENTA_GATEWAY_IMAGE`) so gateway has source metadata

### Security Note

`configure.sh` (and `upgrade.sh`, which runs it) stops before any change when
`AGENTA_CRYPT_KEY`, `AGENTA_SERVICES_INTERNAL_KEY` or `AGENTA_RUNNER_TOKEN` is
unset, blank or `replace-me`. For an existing environment, export the values it
already uses. Keep `AGENTA_CRYPT_KEY` unchanged, or the stored secrets become
unreadable. API and Services must receive the same dedicated value for
`AGENTA_SERVICES_INTERNAL_KEY`. For a new environment, set a unique value for
each credential:

```bash
export AGENTA_CRYPT_KEY="$(openssl rand -hex 32)"
export AGENTA_SERVICES_INTERNAL_KEY="$(openssl rand -hex 32)"
export AGENTA_RUNNER_TOKEN="$(openssl rand -hex 32)"
export POSTGRES_PASSWORD="$(openssl rand -hex 24)"
```

`configure.sh` also sets `AGENTA_ADMIN_KEY` and `AGENTA_MAINTENANCE_KEY`, the keys of
the API's admin and maintenance routes, on the `api` service. `cron` gets
`AGENTA_MAINTENANCE_KEY` and the address of the private port. The script removes from
`cron` every other name that `template/template.json` knows for any service. A setting that
the template does not know stays, and the script prints its name. `cron` does not need it:
if it is a key or a password, remove it from `cron`. For both keys the script keeps the values
the environment has and creates new ones for a fresh environment. Export them only
when you want to choose the values yourself.

`configure.sh` sets `AGENTA_SECRET_TOKEN_KEY`, the key for the internal tokens of agent
runs, on the `api`, `worker-streams` and `worker-queues` services in the same way.

As its last step, `configure.sh` stores an empty `AGENTA_AUTH_KEY` on each service that
still has a value. The API and the workers refuse to start while the variable has a value,
but the images that run before the upgrade can need it. A delete could start a deploy of
these images, because `railway variable delete` has no `--skip-deploys`. Delete the empty
variables yourself when the upgrade is complete.

The script reads the variables again after that. It stops when the old value is still
there, or when the variable is sealed, because Railway does not show a sealed value. Then
delete the variable by hand and run the script again. An old Railway CLI does not list
sealed variables, so update it first if you sealed this one.

`configure.sh` creates the bundled mount store credentials on a fresh Railway
project and reuses them on later deployments. You can provide
`AGENTA_STORE_ACCESS_KEY`, `AGENTA_STORE_SECRET_KEY`,
`AGENTA_STORE_SIGNING_KEY`, and `AGENTA_STORE_JWT_PRIVATE_KEY` to override them.

### Quick Start

```bash
export RAILWAY_API_TOKEN="<token>"
export RAILWAY_PROJECT_NAME="agenta-oss-railway"
export RAILWAY_ENVIRONMENT_NAME="staging"
# Optional but recommended for template export support:
# export AGENTA_GATEWAY_IMAGE="ghcr.io/<org>/<repo>/agenta-gateway:<tag>"

./hosting/railway/oss/scripts/bootstrap.sh
./hosting/railway/oss/scripts/configure.sh
./hosting/railway/oss/scripts/init-databases.sh
./hosting/railway/oss/scripts/deploy-services.sh
./hosting/railway/oss/scripts/smoke.sh
```

#### The web app (`web-mobile`)

`bootstrap.sh` creates a `web-mobile` service with every environment. It is the
only frontend: the gateway routes `/`, `/m` and every other path that `/api` and
`/services` do not claim to it. `web-mobile` redirects `/` to `/m` and old desktop
URLs to their `/m` pages.
An environment bootstrapped before `web-mobile` became standard has no such
service; re-run `bootstrap.sh` to add it. `configure.sh` stops when it is
missing. `deploy-from-images.sh` requires `AGENTA_WEB_MOBILE_IMAGE` and always
deploys it. `upgrade.sh` redeploys it from the `latest` image; use `deploy-from-images.sh` to pin
a tag. `ghcr.io/agenta-ai/agenta-web-mobile` must be readable by Railway.

### Upgrade Existing Deployment

```bash
export RAILWAY_PROJECT_NAME="agenta-oss-railway"
export RAILWAY_ENVIRONMENT_NAME="production"

./hosting/railway/oss/scripts/upgrade.sh
```

Optional flags:

- `UPGRADE_RUN_DB_INIT=false` skips database init.
- `UPGRADE_GATEWAY_RETRY_ON_FAIL=false` skips automatic gateway retry.

### Deploy Current Local Code (Image-Based)

This flow mirrors the `agenta_cloud` pattern where scripts are reusable locally and in CI.

```bash
# Login to GHCR first. Example:
# echo "$GHCR_TOKEN" | docker login ghcr.io -u <github-user> --password-stdin

export GHCR_NAMESPACE="agenta-ai"
export IMAGE_TAG="local-$(git rev-parse --short HEAD)"

./hosting/railway/oss/scripts/build-and-push-images.sh
source ./hosting/railway/oss/.last-images.env

export RAILWAY_PROJECT_NAME="agenta-oss-railway-template"
export RAILWAY_ENVIRONMENT_NAME="production"

./hosting/railway/oss/scripts/deploy-from-images.sh
```

Optional reliability knobs for fresh projects:

- `RAILWAY_POSTGRES_SERVICE` (default `Postgres`)
- `RAILWAY_REDIS_SERVICE` (default `redis`)
- `RAILWAY_INFRA_SETTLE_SECONDS` (default `40`)
- `RAILWAY_APP_SETTLE_SECONDS` (default `60`)
- `RAILWAY_ALEMBIC_MAX_ATTEMPTS` (default `3`)

`deploy-from-images.sh` redeploys Postgres and Redis before running Alembic, then retries Alembic on failure to reduce first-deploy race conditions.
It also deploys `runner` before `services` and configures `AGENTA_RUNNER_INTERNAL_URL` to the runner's private Railway URL.

### Template Export Readiness

Railway template generation requires every service to have source metadata.

- `source.image` works for image-backed services.
- `source.repo` works for repo-linked services.

Run precheck before using the Railway UI template button:

```bash
./hosting/railway/oss/scripts/template-precheck.sh
```

If precheck fails, the usual reason is gateway missing source metadata. The fix is to bootstrap with `AGENTA_GATEWAY_IMAGE` set, or recreate gateway as a repo-linked service.

If services were created earlier without source metadata, Railway template export can still fail. In that case, create a fresh project with the updated bootstrap flow, or recreate affected services with image-backed or repo-backed source.

### Expected Template Inputs

After the current cleanup, app services should no longer ask for most runtime defaults (`PORT`, `SCRIPT_NAME`, Redis URIs, Alembic paths).

Railway may still ask for some Postgres template variables, for example `PGDATA`, `PGPORT`, `POSTGRES_DB`, `POSTGRES_USER`, `SSL_CERT_DAYS`, and `RAILWAY_DEPLOYMENT_DRAINING_SECONDS`.

These come from the managed Postgres service template. They are infrastructure defaults, not Agenta application settings.

Use these values when prompted:

- `PGDATA=/var/lib/postgresql/data/pgdata`
- `PGPORT=5432`
- `POSTGRES_DB=railway`
- `POSTGRES_USER=postgres`
- `SSL_CERT_DAYS=820`
- `RAILWAY_DEPLOYMENT_DRAINING_SECONDS=60`

## Railway-Specific Caveats

### Nginx DNS resolution

Railway private networking uses internal DNS (`*.railway.internal`) to route between services. When a service redeploys, it gets a new internal IP address.

Standard Nginx `proxy_pass` with a literal hostname resolves DNS once at startup and caches the result forever. This means after any upstream service redeploy, Nginx keeps connecting to the dead old IP, causing 504 gateway timeouts.

The fix (already applied in `gateway/nginx.conf`):

1. Use Railway's IPv6 DNS resolver: `resolver [fd12::10] valid=5s ipv6=off;`
2. Use variable-based proxy_pass: `set $upstream "service.railway.internal:PORT"; proxy_pass http://$upstream;`
3. Use explicit `rewrite` rules to strip path prefixes, because variable-based proxy_pass does not do automatic URI replacement like literal proxy_pass with a trailing slash.

### Duplicate volumes

`railway volume add` does not check if a volume already exists at the target mount path. Calling it twice creates duplicate volumes, which prevents the container from starting ("Failed to create deployment").

`bootstrap.sh` now checks `railway volume list --json` before adding a volume.

### API image venv path

The GHCR API image installs packages in `/opt/venv/` but the default `PATH` at build time resolves `python` to `/usr/local/bin/python` (bare system python without packages). When running custom commands (like alembic migrations), use `/opt/venv/bin/python` explicitly.

### Worker Redis defaults

The API image defaults to docker-compose hostnames for Redis (`redis-durable:6381`). On Railway, workers need explicit Redis env vars pointing to `redis://redis.railway.internal:6379/0`.

### Build times on first deploy

First deploys on Railway take longer because Docker layer caches are cold. Deploy now relies mostly on readiness polling in smoke checks instead of fixed sleeps, so slower starts are less likely to fail prematurely.

GitHub preview builds use no registry build cache. Each build starts cold. CI builds the API, web, services, and runner images in parallel matrix jobs. Manual workflow dispatches without a PR number use `manual-<sha>` image tags and skip deploy.

### SDK source in preview builds

API and services Dockerfiles build from the repo root so they can install the branch-local Python SDK and generated Python client directly from `sdks/python` and `clients/python`. Railway preview CI and the local helper script use that same root build context, so no SDK/client injection step is needed.

The `hosting/docker-compose/*gh*.yml` files use the same model for Python images: API and Services build from the repo root, while Web keeps `web/` as its context.

### Smoke check options

The smoke script supports these environment variables:

- `SMOKE_MAX_RETRIES` (default `10`) - legacy retry count used to derive timeout when `SMOKE_MAX_WAIT_SECONDS` is not set
- `SMOKE_SLEEP_SECONDS` (default `5`) - poll interval between readiness checks
- `SMOKE_MAX_WAIT_SECONDS` (default `SMOKE_MAX_RETRIES * SMOKE_SLEEP_SECONDS`) - max wait time per endpoint before failing
- `SMOKE_DOMAIN_MAX_WAIT_SECONDS` (default `SMOKE_MAX_WAIT_SECONDS`) - max wait time for gateway domain resolution
- `SMOKE_CURL_CONNECT_TIMEOUT` (default `5`) - per-request TCP/TLS connect timeout in seconds
- `SMOKE_CURL_MAX_TIME` (default `10`) - max duration per health request in seconds
- `SMOKE_AUTO_REPAIR` (default `false`) - redeploy failing services automatically

For CI, consider `SMOKE_AUTO_REPAIR=false` to get clean pass/fail signals without side effects.

## Rate Limits and Token Types

Railway enforces API rate limits per token tier:

| Plan    | Requests per hour | Requests per second |
|---------|-------------------|---------------------|
| Free    | 100               | -                   |
| Hobby   | 1,000             | 10                  |
| Pro     | 10,000            | 50                  |

Railway has three token types: account (personal), workspace (team), and project.
Account tokens work with the CLI. Workspace tokens carry Pro rate limits but the
CLI rejects them with "Unauthorized" because it internally calls user-scoped
GraphQL queries (like `me { ... }`) that workspace tokens cannot resolve. This is
a known limitation with no fix planned as of February 2026.
See [railwayapp/cli#618](https://github.com/railwayapp/cli/issues/618),
[railwayapp/cli#575](https://github.com/railwayapp/cli/issues/575),
and [railwayapp/cli#789](https://github.com/railwayapp/cli/pull/789).

The standalone deploy scripts use a `railway_call` wrapper (defined in
`lib.sh`) that retries on rate-limit responses with exponential backoff, and
`CONFIGURE_SKIP_UNSETS=true` skips ~73 unnecessary variable-delete API calls
where appropriate. The PR preview flow does not use the CLI at all: it drives
the GraphQL API through `template/lib-graphql.sh` (bounded retries, call
accounting) and makes about 70 calls for a new preview.

## Notes

- The API containers (api, workers, cron, alembic) do not set `AGENTA_LICENSE`. All but `cron` get
  their databases from `POSTGRES_URI_*`, which `configure.sh` sets. The web, web-mobile and services
  containers keep `AGENTA_LICENSE=oss`: the web entrypoint uses it to pick the classic `/w`
  build, and the services use it for the default of provider keys from the environment.
- CI is wired for Railway preview environments via `.github/workflows/14-check-pr-preview.yml` (automatic PR preview entrypoint: build, deploy, tests, cleanup), `.github/workflows/42-railway-build.yml` (reusable/manual image build), `.github/workflows/44-railway-tests.yml` (reusable post-deploy tests), `.github/workflows/45-railway-cleanup.yml` (five-minute sweep and workflow-completion reconciliation, which also clean closed and draft PRs), `.github/workflows/46-railway-preview-comment.yml` (`/preview` comment entrypoint), `.github/workflows/47-railway-template-drift.yml` (daily template drift check), `.github/workflows/48-railway-clone-preview-test.yml` (opt-in real-provider acceptance harness), `.github/workflows/49-railway-lifecycle.yml` (reusable per-PR lifecycle controller for create/deploy/finish/sweep), and `.github/workflows/50-railway-lifecycle-checks.yml` (offline lifecycle regression tests). Workflows 41 and 43 were removed; setup and deploy are now folded into the lifecycle controller.
- Postgres and Redis are provisioned as image-backed services with explicit volume mounts.
- Redis now gets a `/data` volume during bootstrap for persistence.
- `configure.sh` sets `RAILWAY_RUN_UID=0` and `RAILWAY_RUN_GID=0` on the Redis
  service (when present) so Railway does not force a non-root runtime UID.
- Redis deployments use a wrapper entrypoint to prepare `/data` before handing
  off to the official Redis entrypoint, preventing `MISCONF` from RDB write
  permission failures.
- Alembic now creates `agenta_oss_core`, `agenta_oss_tracing`, and `agenta_oss_supertokens` automatically before running migrations.
- OTLP traces and event/record processing require `worker-streams` to be deployed and healthy.
- Evaluation jobs, webhook deliveries, triggers, and interactions require `worker-queues` to be deployed and healthy.
- The scripts intentionally do not persist secrets in git-tracked files.
