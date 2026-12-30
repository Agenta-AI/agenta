## Why

`AGENTA_AUTH_KEY` had two jobs. It opened the admin routes on the public port, and it signed
the internal tokens of agent runs. Each job now has a key of its own: `AGENTA_ADMIN_KEY` and
`AGENTA_MAINTENANCE_KEY` open the private port, and `AGENTA_SECRET_TOKEN_KEY` signs the
tokens. Nothing in Agenta needs the old key any more, so this
change removes it.

## What Changes

- **BREAKING** The public port serves no admin and no maintenance route. Only the private
  port serves them.
- **BREAKING** The API refuses a secret token without a key id. Only
  `AGENTA_SECRET_TOKEN_KEY` signs and verifies.
- **BREAKING** The API and both workers refuse to start while `AGENTA_AUTH_KEY` is set. The
  message says what to do.
- `AGENTA_AUTH_KEY` leaves the code, the Compose files, the Helm chart, the Railway scripts,
  the workflows, the tests and the docs.
- The bundled PostgreSQL of the Helm chart reads its password from the environment
  (`postgresql.auth.usePasswordFiles=false`). The change of this
  setting restarts the database once. An upgrade with `run.sh` or `--reuse-values` keeps the old
  setting until the operator sets the new one.
- **BREAKING** The chart refuses `secrets.existingSecret` with the bundled PostgreSQL when the
  database would mount every key of that Secret. The same holds for the Secret of the admin key.

**Unchanged:** the private port, its two keys, and the two test-stack settings that also open
the private routes on the public port of a test stack.

## Capabilities

### New Capabilities

- `auth-key-removal`: what refuses the old key, what the public port answers, which tokens
  the API accepts, and which keys the bundled database can read.

### Modified Capabilities

None. The changes `admin-private-port`, `admin-callers-private-port` and
`secret-token-signing-key` describe the releases before this one.

## Impact

- API: `api/oss/src/middlewares/auth.py`, `api/oss/src/utils/helpers.py`,
  `api/oss/src/utils/env.py`, `api/entrypoints/routers.py`, `api/ee/src/main.py`.
- Hosting: Compose files and env examples, the Helm chart, the Railway scripts and template.
- Self-hosters must first run the release before this one, move their own scripts to the
  private port, and then remove the old key.
