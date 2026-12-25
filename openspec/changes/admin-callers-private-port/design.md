## Context

Supercronic runs the refresh of the trigger schedules and of the live evaluation runs every
minute. Until now each script floored its own clock to the minute and sent it with an
interval of one minute. The route ran the window that ends at that minute.

## Goals / Non-Goals

**Goals**

- The scheduled jobs use the private port and a key that opens only their routes.
- The refresh routes use the server clock and accept one refresh per minute.
- An operator who upgrades either gets working jobs or a clear error before the deploy.

**Non-Goals**

- Removing the admin routes from the public port, or `AGENTA_AUTH_KEY`.
- Running a missed minute later.

## Decisions

### The server owns the window

The route floors its own UTC clock to the minute and runs the minute before it, the same
window the scripts sent. FastAPI ignores query parameters that a route does not declare, so
an old cron container that still sends them during a rollout keeps working.

### One claim per job and minute

`claim_refresh_window` sets a Redis key per job and minute, only if it is absent, with an
expiry of two minutes. A second call for the same minute finds the key and answers
`{"status": "skipped"}`, and the API logs the job and the minute. The key is never released. A run that fails keeps its claim, which
changes nothing: the scripts never retried within the minute.

If Redis does not answer, the route does not run. It logs an error and answers 500, and the
cron log shows the failure. A second run of a window would start agent sessions twice, which
is worse than a missed minute.

### No fallback key

The scripts do not fall back to `AGENTA_AUTH_KEY`, and neither do the test runners. A fallback
would keep the old key in the cron container and hide a wrong setup.

### An operator's own key list in Helm

An install that sets `secretAccess.keys.cron` to the old key fails at render with
`secretAccess.keys.cron must list AGENTA_MAINTENANCE_KEY`.

A release that runs cron without its own API must set `cron.env.AGENTA_API_PRIVATE_URL`, or
turn cron off with `cron.enabled=false`. The chart refuses to render until one of the two is
set. An empty address is refused too. It also refuses `AGENTA_API_INTERNAL_URL` in `cron.env` or `cron.extraEnv` without the
private address, because the jobs no longer read it. Without the check, the jobs would call an
address that does not exist, and cron would still look healthy.

A release with only the web app renders cron by default, so it must now turn cron off.

### Railway opens the private port

Decided: Railway starts the API with a second bind on port 8001, like the released Compose
files and the Helm chart. Its cron service calls `http://api.railway.internal:8001`. The port
has no public domain, so only the services of the Railway project reach it.

On Railway, Agenta gives cron only the private address and the maintenance key. A preview has
no operator, so the preview script removes everything else except the settings of Railway
itself (`RAILWAY_*`). Both scripts remove the two Railway tokens, `RAILWAY_API_TOKEN` and
`RAILWAY_TOKEN`. `configure.sh` works on a person's own install. It removes every other name that
`template.json` knows for any service, or that an older release gave to cron. A name that Agenta
does not know stays, because a script must not delete another person's setting. The script
prints the name and asks the operator to remove it if it is a key or a password.

A preview that stops before its deploy keeps the list of services to restart in a variable of
its API, so the next run restarts them. When the test-stack switch goes off, the preview gets a
new admin key, because the old one is shared by all CI previews.

### Test stacks

The development stacks bind one port and serve the private routes on it, so their cron
container calls port 8000.

Decided: the Railway previews share one test admin key, the GitHub secret
`AGENTA_TEST_OSS_ADMIN_KEY`, which the workflows pass as `AGENTA_ADMIN_KEY`. The workflows also
set `RAILWAY_PREVIEW_TEST_STACK=true`. Only with that switch does the preview script use the
key and turn the two test-stack settings on, because the tests reach a preview only through its
public address. The switch is separate from the key, because a developer's shell can hold the
admin key of another stack. Each preview still gets a maintenance key of its own.

## Risks / Trade-offs

- **The window follows the arrival time.** If a call arrives more than a minute late, or the
  API clock and the cron clock lie on two sides of a minute, two calls can fall in one minute
  and another minute is not run. Before, the script named the minute.
- **Cron and API versions.** A new cron container needs an API that listens on the private
  port. During the short overlap of a rollout, a job can fail once.

## Migration

Deploy an API that listens on the private port and holds `AGENTA_MAINTENANCE_KEY` before the
new cron container, or both together. To go back, restore the old cron container with
`AGENTA_AUTH_KEY`; the public port still accepts it.
