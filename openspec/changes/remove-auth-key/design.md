## Context

Three earlier changes prepared this one. The API serves its admin and maintenance routes on
the private port. The scheduled jobs and the tools of this repository call that port. The
first token of a run is signed with `AGENTA_SECRET_TOKEN_KEY`; only a run that started before
that release still uses `AGENTA_AUTH_KEY`, until its deadline.

## Goals / Non-Goals

**Goals:** the old key opens nothing and signs nothing; a leftover value is found and not
ignored; the bundled database reads its own password only.

**Non-Goals:** new admin features; a rotation system for the token key; asymmetric signing.

## Decisions

### The process refuses to start while the old key is set

A silent leftover would look as if it still protects something. The API and both workers read
the variable for this check only. A value that is empty or only white space counts as not set.
The placeholder `replace-me` counts as set, because the operator must still remove the line.
The message names the variables that hold the same value as the old key, and never a value. An
operator who copied the old value into a new key must create a new value, because the old one
was shared with more containers.

The Compose files give each container only the names on its list, and the old name leaves the
lists. So a leftover line in an env file reaches no container and has no effect. `run.sh`
checks the env file before it stops the old containers, and it refuses the leftover there.

The chart no longer reads `agenta.authKey`. Its schema refuses unknown names in `agenta`, but
that error does not say what to do. So the schema still accepts this one name, and a template
refuses any value that is not empty. The template checks `secrets.agentaAuthKey` too, the name
from before v0.100.3. The message says to delete it, and which option empties a saved value.
`helm upgrade` stops before it changes anything.

A release that was installed with the old key keeps it in its saved values. `helm upgrade
--reuse-values` puts the saved value back even when the command sets it to null, but an empty
value replaces it. So `hosting/kubernetes/run.sh` keeps that option and passes an empty value
in a file of its own. The file comes before the operator's files, so a key that is still in one
of them is refused. The release then saves an empty `agenta.authKey` and an empty
`secrets.agentaAuthKey`. Its other saved values stay as they were, and no saved value is
written to a file. `--reset-then-reuse-values` is not used, because it loads every new default,
and a new default can move the bundled PostgreSQL to a new major version.

### Railway empties the key

The images that run before the upgrade can need the key until the new ones are deployed. The
Railway API can store a variable without a deploy, but its delete has no such option. So
`configure.sh` and the preview script store an empty value, and `configure.sh` does it as its
last step. An empty value counts as not set. Both read the variables again and stop when the
old value is still there or is sealed.

### The public port answers 404 for every admin path

The auth middleware runs before a route is matched. Without a rule of its own, an admin path
would go through the normal credential check: a request without a credential would get 401,
and `Authorization: Access <key>` would be read as an old API key and count against the limit
for refused keys. So the middleware answers an admin path with the standard 404 before it
reads a credential, and logs the refused call. No router for these paths is mounted on the
public app, so the rule is not the only thing that keeps them closed.

### A token without a key id is refused

The table from key id to key has one entry. The key id stays in the token header, in
`RunDeadline` and in the stored run envelope, for two reasons. During a rolling deploy, a
container of the release before reads an envelope without a key id as "old key". And a later
key needs the same table.

An envelope that a run on the old key stored has no key id. A worker that delivers it cannot
sign for that run. It treats the run as ended, as it does after the deadline. It never signs
such a run with the new key.

### The advisory lock key goes away

`env.postgres.advisory_lock` was derived from `AGENTA_AUTH_KEY`. No code takes that lock. So
the field is removed, and old and new containers that run side by side do not depend on it.

### The bundled database

The PostgreSQL subchart mounts its whole Secret as files by default. With
`secrets.existingSecret` that is the shared Secret with the keys of the platform. The default
becomes `usePasswordFiles: false`, so the pod reads only `POSTGRES_PASSWORD`. An upgrade with
`run.sh` or `--reuse-values` keeps the old setting until the operator sets the new one. The chart
refuses a render in which the database would still mount the shared Secret. Two setups pass: the
setting is `false`, or `global.postgresql.auth.existingSecret` names another Secret. The Secret
of the admin key and the Secret that the chart makes count like the shared one.

## Risks / Trade-offs

- **An operator script still calls the public port.** It gets 404. Before the deploy, the
  access log shows such calls as `credential_kind=auth_key`.
- **A run on the old key is still active.** Its next call is refused, and the run is closed
  after about one minute. Its session cannot continue, so the user must start a new one.
  Sessions that were idle or waited for an approval continue. An approval in a child session of
  such a run has no effect; a new message in that child session works. A run credential lives at
  most 12 hours by default, so nobody is affected when the release before has run for that time.
- **A rollback needs the old key again.** The release before does not start without it. With
  Helm, `helm rollback` does not run the hook that writes the Secret, so the old pods would
  not find the key. Go back with `helm upgrade`, the old chart and the old values.
- **During the Helm rollout,** the hook removes the old key from the chart's Secret before the
  old pods are gone. An old pod that Kubernetes has to create again in that time does not
  start. The other old pods keep serving until the new ones are ready.
- **An operator removed the old key and copied its value into a new key.** No check can find
  this. The docs say to create new values.

## Migration

1. Run the release before for at least 12 hours.
2. Move every script to the private port and the new keys. Check the access log for
   `credential_kind=auth_key`.
3. Remove `AGENTA_AUTH_KEY` from the configuration and deploy this release.
