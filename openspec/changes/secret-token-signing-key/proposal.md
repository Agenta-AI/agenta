## Why

Agent runs, the services, the runner and the gateways call the API with short-lived secret
tokens. `AGENTA_AUTH_KEY` signs these tokens and also opens the admin routes. One value has
two jobs, so it cannot be retired from one job without the other. A later change retires
`AGENTA_AUTH_KEY`. Before that, the signing needs a key of its own.

## What Changes

The change ships in two releases, so that no container ever gets a token it cannot verify.

Release one, **accept**:

- A new optional setting, `AGENTA_SECRET_TOKEN_KEY`. When it is set, the API accepts tokens
  that carry the key id `secret-token-1` and are signed with this key.
- The API and the workers still sign with `AGENTA_AUTH_KEY`, without a key id.
- When the key is set, the API and both workers refuse to start with a weak or reused value.
- Compose, Helm and Railway give the key to the API and the two workers only.

Release two, **sign**:

- The key is **required** for the API and both workers.
- The first token of a run is signed with the new key and carries the key id.
- A token that continues a run keeps the key of that run. A run that started with
  `AGENTA_AUTH_KEY` stays on it until its fixed deadline.

**Unchanged:** `AGENTA_AUTH_KEY` stays required, and opens the admin routes as before. The new
key never opens an admin route.

## Capabilities

### New Capabilities

- `secret-token-signing`: which key signs and verifies a secret token, how a run keeps its
  key, the start checks, and which container holds the key.

### Modified Capabilities

None.

## Impact

- API: `api/oss/src/middlewares/auth.py`, `api/oss/src/utils/env.py`,
  `api/oss/src/utils/helpers.py`, `api/oss/src/core/access/dtos.py`, and in release two every
  caller that mints a token.
- Hosting: the Compose files and env examples, the Helm chart, the Railway scripts and
  template.
- Runner: the key name joins the names that never reach a sandbox.
- Self-hosters should set the key with release one and must set it before release two.
