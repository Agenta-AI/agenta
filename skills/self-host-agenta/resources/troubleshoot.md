# Troubleshooting

Field-verified OSS failures, keyed to the exact error text. Each entry is
symptom -> cause -> fix. If your symptom is not here, the configuration reference
(https://docs.agenta.ai/self-host/configuration) and networking doc
(https://docs.agenta.ai/self-host/infrastructure/networking) are the next stops.

## 1. `could not find runner CLI at /app/runner/src/cli.ts`

**Symptom.** An agent run fails and the API logs show a message like
`<backend> could not find runner CLI at /app/runner/src/cli.ts`.

**Cause.** The `services` container did not get a runner URL, so the SDK adapter fell back to
launching the runner as a subprocess and looked for its CLI on disk. The services image does
not contain the runner, so the CLI is not there. This means `AGENTA_RUNNER_INTERNAL_URL` is
unset or was overridden to empty in your env file.

**Fix.** Point the services container at the runner over HTTP:

```bash
AGENTA_RUNNER_INTERNAL_URL=http://runner:8765
```

Every Compose file sets this on `services` already, so this bites when a custom env file
blanks it out. Confirm your env file does not set `AGENTA_RUNNER_INTERNAL_URL=` to empty. The
`api` container needs the same value for Stop; that is entry 14, and its symptom is different.
Runner variables are in the configuration reference:
https://docs.agenta.ai/self-host/configuration .

## 2. Behind a reverse proxy or Cloudflare, redirects come back as `http://` and drop `/api`

**Symptom.** The stack works on a plain IP, but once you put a proxy (Cloudflare, an
upstream nginx, a load balancer) in front, API calls 307/308-redirect to a `http://` URL and
sometimes lose the `/api` prefix. Login loops or mixed-content errors follow.

**Cause.** The API runs under gunicorn's Uvicorn worker, which only trusts forwarded
headers (`X-Forwarded-Proto`, `X-Forwarded-For`) from clients in its trusted list. The
immediate client is now the proxy, not loopback, so Uvicorn ignores the `https` signal and
builds `http://` redirects. Traefik, in turn, does not trust forwarded headers from the
upstream proxy by default.

**Fix.** Trust the proxy at both hops.

1. Tell Uvicorn to trust forwarded headers from any client, in your env file:

   ```bash
   FORWARDED_ALLOW_IPS=*
   ```

2. Tell Traefik to trust forwarded headers on the web entrypoint. Add to the `traefik`
   service command in your Compose file:

   ```yaml
   - --entrypoints.web.forwardedHeaders.insecure=true
   ```

Set `FORWARDED_ALLOW_IPS=*` only when a trusted proxy sits in front of the stack. It tells
Uvicorn to believe the `X-Forwarded-*` headers on every request.

## 3. Subscription run behaves as if you never logged in

**Symptom.** You mounted `~/.claude` (or another harness login) into the runner for a
personal-subscription run, but the harness prompts to log in again or fails to authenticate.

**Cause.** The runner container runs as the user `node`, uid 1000. A harness login file is
mode `0600` and owned by your host user. If your host uid is not 1000, the container cannot
read the file through the bind mount, so the login looks absent.

**Fix.** Do not copy the login. Mount your real login directory **read-write** and run the
runner as your own user so it can read the file: add `user: "<id -u>:<id -g>"` and `HOME: /tmp`
to the `runner` service. Sharing the real file keeps the container and your own machine in sync;
a copy drifts and dies on the next token rotation (entry 12). The subscription how-to has the
exact override and the `id -u` check: https://docs.agenta.ai/self-host/use-your-own-subscription .

## 4. `permission denied ... /var/run/docker.sock`

**Symptom.** A container or `run.sh` fails with `permission denied` on
`/var/run/docker.sock`.

**Cause.** Your user is not in the `docker` group and cannot reach the Docker daemon.

**Fix.** Run as root, use `sudo`, or add yourself to the group and open a new shell:

```bash
sudo usermod -aG docker $USER   # then start a new shell
```

Docker-group membership is root-equivalent on the host. Grant it deliberately.

## 5. Fresh OSS quick start: supertokens fails on an empty `POSTGRESQL_CONNECTION_URI`

**Symptom.** On a first OSS `--gh` deploy, the supertokens container fails to start or
cannot connect to Postgres, and its config shows an empty `POSTGRESQL_CONNECTION_URI`.

**Cause.** The OSS `gh` Compose file maps
`POSTGRESQL_CONNECTION_URI: ${POSTGRES_URI_SUPERTOKENS}` with **no fallback default**, but
the OSS example env file ships `POSTGRES_URI_SUPERTOKENS` **commented out**. So the variable
is empty and supertokens gets no connection string.

**Fix.** Uncomment the line in your OSS env file:

```bash
POSTGRES_URI_SUPERTOKENS=postgresql://username:password@postgres:5432/agenta_oss_supertokens
```

Match the credentials and DB name to your deployment. This is a known OSS gap; treat it as
pending until the fallback lands upstream.

## 6. `AGENTA_RUNNER_TOKEN is required` — runner won't boot, or runs fail with 401

**Symptom.** One of: the stack refuses to start with
`AGENTA_RUNNER_TOKEN is required`; the runner container exits at boot logging
`AGENTA_RUNNER_TOKEN is required. Generate a secret ...`; or an agent run fails with
`AGENTA_RUNNER_TOKEN is required to call the agent runner ...` or an opaque `401` from the
runner.

**Cause.** The runner token is now **mandatory**. Both the `gh` and `dev` Compose files
guard it as `${AGENTA_RUNNER_TOKEN:?...}`, the runner refuses to boot without it, and the
services→runner call sends it as a bearer token that the runner rejects with `401` if it
does not match. So the token is either blank (won't boot) or set to a **different** value on
the two sides (401 on every run).

**Fix.** Set the **same** non-empty value on both the `services` and `runner` containers —
they read the one `AGENTA_RUNNER_TOKEN`. The example env files ship
`AGENTA_RUNNER_TOKEN=replace-me`; replace it and keep both sides equal. Generate one with:

```bash
openssl rand -hex 32
```

## 7. Durable mounts fail with `503 Mount storage backend is not configured`

**Symptom.** An agent run that reads or writes a session/mounted file fails, the mounts API
returns `503` with `Mount storage backend is not configured`, or files silently do not
persist across runs.

**Cause.** Mount signing is backed by an object store. The `gh` Compose files now bundle a
SeaweedFS `seaweedfs` service and the `api` `depends_on` it, so this works out of the box —
but a custom env file that blanks the `AGENTA_STORE_*` vars, or an older stack from before
the store was bundled, leaves the API with no store to sign against.

**Fix.** Keep the store vars pointing at the bundled service and non-empty:

```bash
AGENTA_STORE_ENDPOINT_URL=http://seaweedfs:8333
AGENTA_STORE_BUCKET=agenta-store
AGENTA_STORE_ACCESS_KEY=...      # example ships replace-me
AGENTA_STORE_SECRET_KEY=...      # example ships replace-me
AGENTA_STORE_SIGNING_KEY=...     # example ships replace-me; openssl rand -base64 32
```

Confirm the `seaweedfs` container is healthy (test.md step 5). To use an external
S3-compatible store (AWS S3, Cloudflare R2, MinIO) instead, point those vars at it and clear
`AGENTA_STORE_SIGNING_KEY` (its presence selects the bundled-SeaweedFS signing path). Store
options are in the configuration reference:
https://docs.agenta.ai/self-host/configuration#store-durable-object-store .

## 8. `docker compose --env-file <name>` silently loads the default env file

**Symptom.** You run `docker compose` directly (not `run.sh`) with a non-default env file,
e.g. `docker compose ... --env-file .env.oss.gh.local up`, and the stack behaves as if it
read a different file: wrong ports, `/api` 404s, or missing runner/store values.

**Cause.** The Compose services load their env via `env_file: ${ENV_FILE:-<default>}`.
`--env-file` only feeds variable **interpolation**; it does **not** set the `ENV_FILE`
variable, so `${ENV_FILE:-<default>}` falls back to the committed default file — not the one
you passed.

**Fix.** Prefer `run.sh`, which exports `ENV_FILE` for you. If you must drive Compose
directly, use the default filename, or set `ENV_FILE` — export it, or put
`ENV_FILE=<path>` inside the env file you pass to `--env-file`:

```bash
export ENV_FILE=.env.oss.gh.local
docker compose -f <compose-file> --env-file "$ENV_FILE" up -d
```

## 9. Daytona runs lose their files, and the runner logs `mount degraded`

**Symptom.** With the Daytona sandbox, an agent's working directory is empty on the next
turn, files it wrote earlier are gone, and the run itself does not fail. The only trace is a
`mount degraded` line in the runner logs.

**Cause.** A Daytona sandbox runs in the cloud and reaches the durable store over the public
internet, using the endpoint baked into the signed mount credentials
(`AGENTA_STORE_ENDPOINT_URL`). The bundled store defaults to `http://seaweedfs:8333`, a
Compose service name the internet cannot resolve, so the sandbox cannot mount it. The runner
skips the mount instead of failing the turn, which is why the loss is silent. Local-sandbox
runs never hit this, because they reach the store from inside the Compose network.

**Fix.** Publish the store on a public endpoint and point `AGENTA_STORE_ENDPOINT_URL` at it.
The `gh` stacks can route the bundled store through traefik on its own subdomain; this is off
by default. Pick a hostname, add a DNS record for it, and set:

```bash
AGENTA_STORE_TRAEFIK_ENABLE=true
AGENTA_STORE_DOMAIN=store.example.com
AGENTA_STORE_ENDPOINT_URL=https://store.example.com
```

Recreate the stack and rerun. A healthy session logs `remote mounted ... (verified alive)`
instead of `mount degraded`, and the file survives the next turn. An external S3-compatible
store (AWS S3, Cloudflare R2, MinIO) already reachable from the internet works too. Full
recipe, with the TLS and external-S3 variants, in step 4 of the Daytona doc:
https://docs.agenta.ai/self-host/agent-execution/daytona .

## 10. `The agent could not enforce its permission policy` and the run is stopped

**Symptom.** On the Pi harness, a run stops with an error that begins
`The agent could not enforce its permission policy: the permission component failed to
install`. It states that the run was stopped so no tool ran outside your policy, and asks you
to make the runner's Pi agent directory writable or rebuild and republish the runner image.

**Cause.** Pi enforces a permission policy through a small component the runner installs into
its Pi agent directory (`PI_CODING_AGENT_DIR`, default `/pi-agent`) at the start of each run.
If that directory is not writable by the `node` user the runner runs as, the install fails.
Rather than continue with the policy silently disabled, the run now stops. A policy that
allows every tool does not need the component and is unaffected. This bites an older or
hand-built runner image whose Pi agent directory `node` cannot write.

**Fix.** Use the current published runner image, which creates `/pi-agent` writable by the
`node` user, so a fresh pull needs no action. If you build the runner image yourself, create
that directory and grant `node` write access, then rebuild and republish. Managed-key and
no-key local runs also fall back to a per-run temporary directory the runtime user owns; the
gotcha remains for a subscription run, which must use the operator's mounted Pi agent
directory.

## 11. `docker compose up` fails with `... not found` or `manifest unknown` on an image

**Symptom.** Pulling an image fails and the stack does not start, for example
`failed to resolve reference "ghcr.io/agenta-ai/agenta-runner:latest": not found` or
`manifest unknown`.

**Cause.** The image tag you are pulling is not published to the registry. The Compose files
default every image to `:latest`; a tag that has not been published yet, or a pinned version
that predates a service, does not exist.

**Fix.** Pin the image tags to a published release version in your env file. Use the same
version for all four services:

```bash
AGENTA_WEB_IMAGE_TAG=v0.105.6
AGENTA_API_IMAGE_TAG=v0.105.6
AGENTA_SERVICES_IMAGE_TAG=v0.105.6
AGENTA_RUNNER_IMAGE_TAG=v0.105.6
```

Version pinning: https://docs.agenta.ai/self-host/faq .

## 12. A subscription login works, then dies about a day later

**Symptom.** A personal-subscription run worked yesterday. Today the harness prompts to log in
again, with no configuration change.

**Cause.** You mounted a *copy* of your login instead of the real file. Your own machine and the
container each hold the same login token, and the provider rotates the token on refresh. When
your own machine refreshes, the container's copy is left holding the retired token and stops
working. Two sessions sharing the *same* file stay in sync; a copy drifts.

**Fix.** Mount your real login directory **read-write** (not a copy), so the container and your
own machine share one file. On a host whose uid is not 1000, run the runner as your own user
instead of copying (entry 3). The subscription how-to has the override:
https://docs.agenta.ai/self-host/use-your-own-subscription .

## 13. `record log is unreadable; cannot rebuild the conversation`, and every runner callback 401s

**Symptom.** On a deployment reachable by a public hostname, agent runs fail with
`Agent run failed: session <id> record log is unreadable; cannot rebuild the conversation`
while the rest of the app works. The runner logs show:

```
[sessions] stream sessionOwned=true sessionId=... cred=DROPPED(endpoint-not-agenta-ingest)
[sessions/records-query] query FAILED session=...: HTTP 401
[sessions/alive] heartbeat HTTP 401 session=... turn=...
[sessions/persist] DROPPED session=... after 6 retries: HTTP 401
```

The API logs show `401` on `/sessions/records/ingest`, `/sessions/records/query`, and
`/sessions/streams/heartbeat`, with `reason=None` (no Authorization header at all, as opposed to a
rejected one). A related symptom without the error: the agent forgets earlier turns.

**Cause.** The `runner` service has no `AGENTA_API_URL`. Every run carries the trace endpoint the
API built from its own public base, e.g. `https://agenta.example.com/api/otlp/v1/traces`, while the
runner is usually given only its in-network hop, `AGENTA_API_INTERNAL_URL=http://api:8000`. The
runner matches the run's endpoint against the API bases it knows to decide whether the run's
credential belongs to this platform or to a third-party OTLP collector. The public endpoint matches
neither base it knows, so it withholds the credential and every callback to the API is rejected.
Nothing is written to the conversation record log and nothing can be read back.

This bites Compose deployments, not Helm: the chart always sets `AGENTA_API_URL` on the runner pod.
It appeared in v0.114.0, which is when the runner started attributing the credential this way.

**Fix.** Set `AGENTA_API_URL` on the runner to the same public API base the `api` and `services`
containers use, then recreate the runner:

```bash
docker compose up -d --force-recreate runner
docker compose exec runner printenv AGENTA_API_URL   # confirm it landed
```

Watch out for the same trap as entry 8, in the other direction. The runner's Compose block reads
`AGENTA_API_URL: ${AGENTA_API_URL:-}`, which comes from **interpolation** (the shell, or
`--env-file`), while `api` and `services` read theirs from `env_file:`. So the variable can be
present in the api container and absent in the runner from one and the same file. Two ways it goes
missing:

- The file is passed as `env_file:` only. Export it, or pass the same file with `--env-file`.
- An override compose file declares `AGENTA_API_URL:` with **no value** for the runner. That form
  tells Compose to pass the variable through from the host shell, and to leave it unset entirely
  when the shell does not have it. Give it a value, or export it before `docker compose up`.

Tell the two empty cases apart from the runner log: `cred=DROPPED(endpoint-not-agenta-ingest)` is
this entry, and `cred=ABSENT(caller-sent-none)` means the caller sent no credential at all, which is
a different problem.

Sessions that ran while this was broken keep the gaps in their history. They stop erroring once the
variable is set, but the turns recorded during the outage stay lost. New sessions are unaffected.

## 14. Stop does nothing, and the api logs `cancel: no runner internal_url/token configured`

**Symptom.** You press Stop on a running agent turn and nothing happens. The api log shows, at
the moment of the Stop and again on each retry:

```
[WARN.] cancel: no runner internal_url/token configured; command <id> cannot be delivered
[WARN.] control delivery unreachable for command=<id> session=<id>: no detail
```

A few minutes later the chat shows "The agent stopped responding and the run was closed", the
warm sandbox is gone, and the next send starts cold. The runner log shows the turn healthy the
whole time (`heartbeat OK running=true`). If the turn finishes on its own first, the session stays
in state "stopping" and the composer on `/m` keeps showing the Stop button. Runs themselves work,
and the sanity check in test.md passes.

**Cause.** The `api` container has no `AGENTA_RUNNER_INTERNAL_URL`. The api delivers a Stop to the
runner directly, over the same URL and token the `services` container uses for runs. Without the
URL it cannot deliver the cancel, retries three times, and then closes the healthy turn as lost.
The `gh.local` (oss and ee) and `gh.ssl` Compose files before Agenta v0.115.3 set the URL on
`services` only, and the example env files ship it commented out, so the api never gets it.

**Fix.** Give the `api` service the same URL and token as `services`, then recreate it:

```bash
docker compose exec api printenv AGENTA_RUNNER_INTERNAL_URL   # empty means this entry
docker compose up -d --force-recreate api
```

On a Compose file older than v0.115.3, add both lines to the `api` service's `environment`
block, next to `SCRIPT_NAME`:

```yaml
- AGENTA_RUNNER_INTERNAL_URL=${AGENTA_RUNNER_INTERNAL_URL:-http://runner:8765}
- AGENTA_RUNNER_TOKEN=${AGENTA_RUNNER_TOKEN:?AGENTA_RUNNER_TOKEN is required}
```

Or upgrade to v0.115.3 or later, whose Compose files carry them. Press Stop on a new turn: the
turn ends within a second and the `cannot be delivered` line does not appear.

## 15. A chat does not continue after an approval or a second message

**Symptom.** One or more of these:

- A chat starts, but it does not continue after you answer an approval or send a second message.
- A chat does not start, and shows `Services unavailable.` or `Services request timed out.`
- Schedules or evaluations fail.

The log of the API or of a worker has this warning. It ends with the address that the container called:

```
[WARN.] [services] This container cannot reach the services container. Set AGENTA_SERVICES_INTERNAL_URL to an address this container can open. ... host=services port=9999 error=ConnectError
```

Search all three logs for it:

```bash
docker compose logs api worker-streams worker-queues | grep 'cannot reach the services container'
```

**Cause.** The API and the workers start runs, and deliver approval answers and queued messages, by
calling the `services` container. The connection to the address in the warning fails. The host in the
warning tells you which case you have:

- **It is your public host name.** The containers cannot open the public address. For example, the
  name exists only in a private DNS or a VPN. The browser can still open it, so the rest of the app
  works.
- **It is an internal name.** `AGENTA_SERVICES_INTERNAL_URL` has a wrong host or port, or the services
  container is down. Agenta does not try the public address after a failure.
- **It is the services Service of a Kubernetes cluster.** The value can be correct while a
  NetworkPolicy (a rule that limits connections between pods) blocks the call. This happens in a
  cluster that denies connections by default and has no rule for this path.

The warning appears only when the connection fails. If the containers use the public address and an
access gateway asks every caller to sign in, the gateway answers and the log has no warning. Step 3
of test.md then does not print `{"status":"ok"}`. The fix is the same.

**Fix.** On Compose, remove your own `AGENTA_SERVICES_INTERNAL_URL` from the env file so that the
default `http://services:8080` applies. If the services container runs outside the install, set an
address that the API container can open. Then recreate the three callers and rerun step 3 of test.md:

```bash
docker compose up -d --force-recreate api worker-streams worker-queues
```

The Compose files read this variable through **interpolation**, so pass the env file with `--env-file`
or use `run.sh` (entries 8 and 13). If you keep your own copy of a Compose file, add this line to the
`environment` block of all three services:

```yaml
- AGENTA_SERVICES_INTERNAL_URL=${AGENTA_SERVICES_INTERNAL_URL:-http://services:8080}
```

On Kubernetes, test the path first (release `agenta`, namespace `agenta`). The answer is `200`:

```bash
kubectl -n agenta exec deploy/agenta-api -- \
  curl -sS --max-time 10 -o /dev/null -w '%{http_code}\n' http://agenta-services:80/health
```

If it fails while the services pods are ready, allow the `api`, `worker-streams` and `worker-queues`
pods to reach the services pods. If you also deny outgoing connections, allow the path in the egress
policy of the three callers. If the path works, correct `agenta.servicesInternalUrl`. Example policy:
https://docs.agenta.ai/self-host/deploy/kubernetes-production .

If the API and the workers do not start, look for `AGENTA_SERVICES_INTERNAL_URL must` or
`AGENTA_SERVICES_INTERNAL_URL is not a valid URL` in their logs. The value is not valid, and the line
names the rule that it breaks.

Older versions do not have this setting and always call `AGENTA_SERVICES_URL`. On those versions the
log line can be `The API cannot reach AGENTA_SERVICES_URL`, or absent. Upgrade, or make the public name
reach your proxy from inside the containers:
https://docs.agenta.ai/self-host/infrastructure/networking .
