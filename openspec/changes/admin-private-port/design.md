## Context

Today, at `v0.133.7`:

- The auth middleware treats a request as an admin call when its path contains `/admin/`,
  and accepts `Authorization: Access <AGENTA_AUTH_KEY>` (`verify_access_token`,
  `api/oss/src/middlewares/auth.py:880`). A missing or wrong key gets
  `404 {"detail":"Not Found"}` (`_refuse_admin`, `auth.py:906`), and each admin router also
  has the route dependency `require_admin` (`auth.py:926`).
- The same value signs the internal tokens of the API and the workers
  (`_SECRET_KEY = env.agenta.auth_key`, `auth.py:245`).
- The eight scheduled jobs send the same value to `/admin/...` on the public port (for
  example `api/oss/src/crons/gateways.sh:26`).
- The API binds one port (`--bind 0.0.0.0:8000`,
  `hosting/docker-compose/oss/docker-compose.gh.yml:55`;
  `hosting/kubernetes/helm/templates/api-deployment.yaml:107`).
- The access line writes `credential_kind=admin` for a call with `AGENTA_AUTH_KEY`
  (`api/oss/src/middlewares/access_log.py:111`).

The routes have two classes. **Maintenance routes** are the eight routes that the scheduled
jobs call (usage report, three retention flushes, the gateway sweep, the two refreshes and
the heartbeat). **Admin routes** are all the others under `/admin/`: accounts and billing. A
person calls them.

## Goals / Non-Goals

**Goals**

- The admin and maintenance routes are served on a port that no proxy or Ingress exposes.
- Each route class has a key of its own. A key opens only its class.
- Only the `api` container holds the two keys.
- Every caller that works today keeps working after the upgrade.

**Non-Goals (later)**

- Release two: the scheduled jobs call the private port with `AGENTA_MAINTENANCE_KEY`. The
  cron container then also holds that key.
- Release three: the public port serves no `/admin/` route, and `AGENTA_AUTH_KEY` is
  retired. The chart then also refuses an existing shared Secret with the bundled PostgreSQL
  unless the database reads only its password.
- The key that signs internal tokens. It is out of scope here and decided separately; the
  change for the credential of each run owns that key and its switch.
- A record of the targets of an admin call (which accounts it acted on), and who the person
  behind a call is.

## Decisions

### One process, two ports

| Option | Trade-off |
| --- | --- |
| **A second bind in the same API process, with a dispatcher that picks the app by the local port** | No new workload. The API pods hold the admin key, but they already hold the database password. |
| A separate Deployment for the private routes | Keeps the admin key out of the public pods. Costs a second set of pods, rollouts and probes. |

The dispatcher is the outermost ASGI layer. A connection on the private port goes to the
private app. Everything else goes to the public app: the public port, a scope with no
server address, and any other port.

### The key picks the route table before routing

| Option | Trade-off |
| --- | --- |
| **Check the key first, then route inside the table of the key's class** | A caller without a valid key cannot tell an existing route from a missing one: no 405 and no 422 before the key check. |
| A route dependency only | FastAPI answers 405 and 422 before a dependency runs, which shows which routes exist. |

The private app holds two route tables, admin and maintenance. Each mounted router also has
the class dependency (`require_admin_key` or `require_maintenance_key`), so a route that
lands in the wrong table still refuses the other key.

### A new key must not equal the old key

The API refuses to start when `AGENTA_ADMIN_KEY` or `AGENTA_MAINTENANCE_KEY` equals
`AGENTA_AUTH_KEY`, `AGENTA_CRYPT_KEY`, `AGENTA_SERVICES_INTERNAL_KEY` or
`AGENTA_RUNNER_TOKEN`, or when the two are equal. Without this check, an operator could copy
the old value into a new key, and the old value would stay valid after release three.

### The setting for test stacks

Tests create accounts through an admin route from places that cannot reach a private port
(CI runners, preview stacks, a developer's machine).
`AGENTA_API_PRIVATE_ROUTES_ON_PUBLIC_PORT_ENABLED` serves the private routes on the public
port too, with the same key rules. Two guards keep it off in production: the API refuses to
start with it next to a live Stripe key, and the Helm chart sets it to `false` and refuses
it in `api.env` and `api.extraEnv`.

### The access line of the private port

The private app writes the existing access line for every request, served or refused.
`AGENTA_LOGGING_ACCESS_ENABLED` does not turn it off there. The line has a new field,
`listener_kind` (`public` or `private`). `credential_kind` is `admin` or `maintenance` for
the two new keys, and `auth_key` for `AGENTA_AUTH_KEY` on the public port (today: `admin`).

### Two documented limits of the chart

| Point | Decision |
| --- | --- |
| With `secrets.existingSecret` and the bundled PostgreSQL, the database subchart mounts the whole shared Secret, which now also holds `AGENTA_MAINTENANCE_KEY` | **Documented limit.** The docs tell operators to set `postgresql.auth.usePasswordFiles=false`. The chart refusal comes with release three. The same mount already holds `AGENTA_AUTH_KEY`. |
| An Ingress annotation with raw proxy configuration can route to the private Service by address; the chart cannot read such text | **Documented limit.** The chart refuses ingress values that name the private Service. The key still gates every route. |

## Risks / Trade-offs

- A self-hosted install that upgrades without the two keys does not start. The start message
  names the variable to fix, and the upgrade page gives the steps.
- In Compose, and in a cluster without an enforced NetworkPolicy, every container on the
  network can connect to the private port. There the keys are the only gate, so only the
  `api` container gets them.
- `kubectl port-forward` does not pass through the pod network, so the NetworkPolicy does
  not limit it. The cluster's access rules decide who may port-forward.
- Railway binds one port per service in this release. A Railway install keeps the admin
  routes on the public port with `AGENTA_AUTH_KEY`; the new keys are set but open nothing
  there unless the test-stack setting is on.
- A log filter on `credential_kind=admin` for calls with `AGENTA_AUTH_KEY` must change to
  `auth_key`.

## Migration

1. Before the upgrade, create one new value per key (`openssl rand -hex 32`).
2. Compose: add both keys to the env file and use the Compose file of the release.
3. Helm: set `agenta.adminKey` and `agenta.maintenanceKey`. With `secrets.existingSecret`,
   add `AGENTA_MAINTENANCE_KEY` to that Secret and name a second Secret that holds only
   `AGENTA_ADMIN_KEY` in `secrets.existingAdminKeySecret`.
4. Railway: `configure.sh` creates both keys on the `api` service.
5. No caller changes. Scripts that call `/admin/` on the public port with `AGENTA_AUTH_KEY`
   keep working until release three.
