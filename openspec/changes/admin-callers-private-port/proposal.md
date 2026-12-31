## Why

The API serves its admin routes and its maintenance routes on a private port, each with a key
of its own (change `admin-private-port`). The scheduled jobs and our tests still call the
public port with the old key, `AGENTA_AUTH_KEY`. The public port
can stop serving these routes only after they move.

The refresh routes use the server clock and accept one refresh per minute.

This change is the first of four steps. After it, nothing of ours needs `AGENTA_AUTH_KEY` on the
public port. The next two steps give the signing of run tokens to a key of its own, and the last
step removes `AGENTA_AUTH_KEY`.

## What Changes

- The eight cron scripts call `AGENTA_API_PRIVATE_URL` (default `http://api:8001`) with
  `AGENTA_MAINTENANCE_KEY`.
- The two refresh routes (trigger schedules, live evaluation runs) take the window from the
  server clock and run each minute once. They ignore `trigger_interval` and
  `trigger_datetime`.
- In Compose, Helm and Railway, the cron container gets the maintenance key and the private
  address, and no longer gets `AGENTA_AUTH_KEY`. On Railway the scripts
  also remove every other Agenta setting from it.
- Railway starts the API with a second port.
- The test runners and fixtures read `AGENTA_ADMIN_KEY`, with no fallback to the old name.
- **Unchanged in this release:** `AGENTA_AUTH_KEY` still opens every `/admin/` route on the
  public port, for the scripts of self-hosters.

## Capabilities

### New Capabilities

- `private-port-callers`: who calls the private port and with which key, and the window of the
  two refresh routes.

### Modified Capabilities

None. The changes `admin-private-port` and `secrets-per-workload` say that only the `api`
container holds the maintenance key and that cron holds `AGENTA_AUTH_KEY`. The requirements
here replace those two statements.

## Impact

- API: the eight cron scripts, `api/oss/src/utils/refresh_window.py` (new), and the routers of
  the trigger schedules and the evaluation runs.
- Hosting: the Compose environment lists, the cron template and key list of the Helm chart,
  the Railway Dockerfiles, scripts and template.
- Tests: the runners and fixtures of `api/`, `sdks/python/`, `services/` and two web packages.
- Self-hosters: a Helm install with its own `secretAccess.keys.cron` must list the new key.
  A release without an API must name the private address for cron, or turn cron off. The
  upgrade page says how, and asks operators to move their scripts to the private port.
- Later release (not in this change): remove the admin routes from the public port.
