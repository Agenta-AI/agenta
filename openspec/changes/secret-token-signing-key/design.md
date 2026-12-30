## Context

`sign_secret_token` makes an HS256 token, and `verify_secret_token` checks it. Both use
`AGENTA_AUTH_KEY`. A run credential has a fixed deadline in the claim `run_deadline_at`. A
renewal, a gateway exchange and a child run copy that deadline into the new token.

## Goals / Non-Goals

**Goals:** a separate signing key; a rolling deploy without refused tokens; a run
keeps one signing key until its deadline.

**Non-Goals:** removing `AGENTA_AUTH_KEY`; asymmetric signing; a general key rotation system.

## Decisions

### A fixed table from key id to key

The header field `kid` selects the key: no `kid` means `AGENTA_AUTH_KEY`, `secret-token-1`
means `AGENTA_SECRET_TOKEN_KEY`. Any other value is refused. The `kid` comes from the
unverified header and does nothing except select the key. The algorithm list is fixed to
`HS256`. Trying one key after the other was rejected, because then a token would not say which
key made it.

### Accept first, sign one release later

During a rolling deploy, old and new containers serve requests side by side. If one release
did both, a new container could sign a token that an old container refuses.

### The deadline and the key id travel together

In release two, a run is described by one value, `RunDeadline`, with the deadline and the
signing key id. `sign_secret_token` has a required argument for it. `None` means the first token
of a run and selects the new key. Any other value selects the key of the run. A caller cannot
copy the deadline and forget the key, because there is no separate deadline argument.

Request state alone is not enough. A message to a child run is stored and can be delivered
later by a worker. So the run envelope stores the key id of the parent run next to its
deadline, in `parent_run_signing_key_id`. The envelope model refuses unknown fields, so release one
already reads the field, and release two writes it. A stored envelope without the field means
the old key.

A run credential without the claim `run_deadline_at` (from a version before the claim) gets a
deadline when the API verifies it, as before this change, and keeps its key. So every run
credential continues as a continuation, never as a first token.

An answer to an approval starts a new execution with a new deadline, as before this change. So
its token is a first token, unless the stored envelope names a parent run.

## Risks / Trade-offs

- An install that skips release one has old containers that refuse the new tokens for a short
  time during a rolling deploy. A run in progress can fail and needs a restart.
- During the deploy of release two, a container of release one that continues a run with a new
  key token signs with the old key. That run then stays on the old key until its deadline.
- `AGENTA_AUTH_KEY` stays a valid signing key until a later change removes it.
- With an existing Kubernetes Secret, the chart cannot see whether the key is there. In
  release one the reference is optional, so a missing key does not stop a pod. A
  `secretAccess` list without the name does not stop the render either; the install notes say
  so. In release two it stops the render.

## Migration

1. With release one, create a value with `openssl rand -hex 32` and set it for the API and both
   workers. Restart them.
2. Deploy release two when every container of release one has the key.
3. Rollback from release two to release one is safe while the key stays set.
