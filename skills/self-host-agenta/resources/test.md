# Test the deployment

Testing has levels. Always run the sanity check. Then ask the user whether they want to go
further, and tell them the rough time cost so they can choose. Do not run the deeper tests without
asking.

If a step fails, go to [troubleshoot.md](troubleshoot.md), fix, and rerun. Replace `localhost` with
the host, and add the port if you changed `TRAEFIK_PORT`.

The `docker compose` commands name the project with `-p`, so they work from any folder and need no
env file. The project is `agenta-oss-gh`, or `agenta-gh-ssl` if you started with `--ssl`. To start or
recreate containers, use the `run.sh` command from the quick start, not `docker compose up`.

## Sanity check (always run, about a minute)

This proves the stack is alive. Run all four.

### 1. API health -> 200

The API mounts under `/api`, so through Traefik the health route is `/api/health`:

```bash
curl -fsS http://localhost/api/health && echo OK
```

A 200 JSON body means the API is up. The first start takes a few minutes, because it runs the
database migrations. If the API container restarts instead, read its log:

```bash
docker compose -p agenta-oss-gh logs --tail 50 api
```

### 2. Runner reachable from the API container

The API and the `services` container call the runner over the internal network. Read the address in
both containers, then call it from the API:

```bash
docker compose -p agenta-oss-gh exec services printenv AGENTA_RUNNER_INTERNAL_URL   # runs
docker compose -p agenta-oss-gh exec api printenv AGENTA_RUNNER_INTERNAL_URL        # Stop
docker compose -p agenta-oss-gh exec api curl -fsS http://runner:8765/health
```

The first two print `http://runner:8765`. The third returns the runner identity as JSON. If it fails,
read the start of the runner log. The runner stops at startup when its configuration is not valid,
and the log names the setting:

```bash
docker compose -p agenta-oss-gh logs runner | head -20
```

### 3. Services reachable from the API container

The API and the workers call the `services` container at `AGENTA_SERVICES_INTERNAL_URL`. Read the
value, then open the health route at that address from inside the API container:

```bash
docker compose -p agenta-oss-gh exec api printenv AGENTA_SERVICES_INTERNAL_URL
docker compose -p agenta-oss-gh exec api sh -c 'curl -fsS --max-time 10 "$AGENTA_SERVICES_INTERNAL_URL/health"'
```

The first command prints `http://services:8080`, unless you set another address. The second prints
`{"status":"ok"}`. If it prints anything else, chats and schedules fail too ([troubleshoot.md](troubleshoot.md),
"A chat does not continue"). Run `printenv` in `worker-queues` and `worker-streams` as well. All three
containers need the same value.

If the first command prints nothing, the version may not have the setting
([decisions.md](decisions.md), "Public and internal addresses").

### 4. Sign up and reach the studio

Open `http://localhost` (or your host URL) in a browser, sign up, and land in the studio. The first
account gets its own organization. If sign-up loops or redirects to `http://` behind a proxy, see
the redirect row in [troubleshoot.md](troubleshoot.md).

On a remote host, also run "Remote only" below.

## Ask before going further

Once the sanity check passes, ask the user which they want:

- **Nothing more.** The stack is up and reachable.
- **A quick functional check (a few minutes).** Run one prompt through an agent (level 1 below).
- **A full end-to-end check (about 15 to 20 minutes).** Every agent feature: a tool call, durable
  mounts, and where the run executed (levels 1 to 3 below).

## Level 1: run a prompt

In the studio:

1. Create an agent. Give it an instruction.
2. Run a plain prompt. Confirm the agent responds.

If model auth fails, revisit decision 2 in [decisions.md](decisions.md). If the run fails with
another error, search [troubleshoot.md](troubleshoot.md) for the text.

## Level 2: tool call and durable mounts

1. Enable one tool on the agent and run a prompt that exercises it. Confirm the tool call happens and
   the run finishes without error.
2. Confirm the file store is healthy, then prove persistence: run the agent so it writes a file in
   its working directory, run it again, and confirm the file is still there.

```bash
docker compose -p agenta-oss-gh ps seaweedfs   # STATUS shows "healthy"
```

A `503 Mount storage backend is not configured` or a file that is gone in the next run means the
store is missing or not reachable ([troubleshoot.md](troubleshoot.md)).

## Level 3: confirm the run executed where you chose

- **Local sandbox:** the run completes, and the runner log shows it and has no `mount degraded` line.
- **Daytona:** the run creates a sandbox in your Daytona account, and Daytona stops and deletes it
  after the idle time. The runner log shows `remote mounted ... (verified alive)`. If files are gone
  in the next turn and the log has `mount degraded`, the sandbox cannot reach the store. Smoke test:
  https://agenta.ai/docs/self-host/agents/daytona.md

## Remote only: published ports are loopback-bound

On a public host, confirm that Postgres, the file store and the Traefik dashboard are not on the
internet:

```bash
docker compose -p agenta-oss-gh ps --format '{{.Service}}\t{{.Ports}}' | grep -E 'postgres|traefik|seaweedfs'
```

Postgres (`5432`), the store (`8333`) and the dashboard (`8080`) must show `127.0.0.1:`, not
`0.0.0.0:`. If one shows `0.0.0.0`, see [harden.md](harden.md).

When the chosen level passes, offer feedback ([send-feedback.md](send-feedback.md)).
