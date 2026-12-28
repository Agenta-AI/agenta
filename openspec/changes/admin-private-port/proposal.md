## Why

The API serves its admin routes (accounts, billing) and its maintenance routes (the eight
routes that the scheduled jobs call) on the same port as the public API. One value,
`AGENTA_AUTH_KEY`, opens all of them, and most containers of an install hold that value.
So the admin routes are as reachable as the public API, and the key that opens them has many
holders.

This change is release one of three. It adds a second port that only serves these routes,
and two keys with one job each. Nothing that works today stops.

## What Changes

- The API process listens on a second port, the **private port** (default `8001`). It serves
  only the admin routes and the maintenance routes. No Ingress, proxy or published port
  leads to it.
- Two new required keys: `AGENTA_ADMIN_KEY` opens the admin routes, and
  `AGENTA_MAINTENANCE_KEY` opens the maintenance routes. Neither opens the other class.
- A request on the private port without a valid key gets `404 {"detail":"Not Found"}`, the
  answer of a path that no route claims.
- The API refuses to start when a new key is missing, shorter than 32 characters, equal to
  the other new key, or equal to `AGENTA_AUTH_KEY` or another platform key.
- Only the `api` container holds the two keys, in Compose, Helm and Railway.
- Helm adds the Service `<release>-api-private`, a Secret of its own for the admin key, and
  a NetworkPolicy rule that lets only the cron pods reach the private port.
- A setting for test stacks, `AGENTA_API_PRIVATE_ROUTES_ON_PUBLIC_PORT_ENABLED`, serves the
  private routes on the public port. The API refuses it next to a live Stripe key, and the
  chart refuses it always.
- Every request to the private port writes one access line, with the new field
  `listener_kind`. In the access line, `credential_kind=admin` now means the admin key;
  `AGENTA_AUTH_KEY` is written as `auth_key`.
- **Unchanged in this release:** `AGENTA_AUTH_KEY` still opens every `/admin/` route on the
  public port. The scheduled jobs still call the public port with it.

## Capabilities

### New Capabilities

- `admin-private-port`: the private port, its two keys and their route classes, the start
  checks, the test-stack setting, which container holds the keys, and the access line of the
  private port.

### Modified Capabilities

None.

## Impact

- API: `api/oss/src/middlewares/private_port.py` (new), `api/entrypoints/routers.py`,
  `api/ee/src/main.py`, `api/oss/src/utils/env.py`, `api/oss/src/utils/helpers.py`,
  `api/oss/src/middlewares/access_log.py`, and the routers of the eight maintenance routes
  (renamed to `maintenance_router`).
- Hosting: the seven Compose files and four env examples, the Helm chart (templates, values,
  schema, tests), the Railway scripts and template.
- Runner: the two key names join the names that never reach a sandbox.
- Self-hosters must set two new keys before they upgrade. The upgrade page says how.
- Later releases (not in this change): release two moves the scheduled jobs to the private
  port with the maintenance key. Release three removes the admin routes from the public port
  and retires `AGENTA_AUTH_KEY`.
