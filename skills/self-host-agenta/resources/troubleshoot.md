# Troubleshooting

Find the error text or the symptom in the table. Then open the page and read the named section. Some
pages are long, so search the page for the error text:

```bash
curl -fsS https://agenta.ai/docs/self-host/reference/configuration.md | grep -n -A 20 'could not find runner CLI'
```

After you change the env file, run the same `run.sh` command that you started Agenta with. It recreates
the containers whose settings changed. Do not leave out `--ssl` or `--nginx` if you used them: without
`--ssl`, the command starts a second, empty installation.

In the table, each page is under `https://agenta.ai/docs/self-host/`.

## The stack does not start

| Error text or symptom | Page | Section |
|---|---|---|
| `permission denied` on `/var/run/docker.sock` | `quick-start.md` | Permission denied on docker.sock |
| `cannot expose privileged port 80`, or the port is in use | `quick-start.md` | Use another port. Rootless Docker needs a port of 1024 or higher |
| An image is `not found`, or `manifest unknown` | `quick-start.md` | An image is not found |
| `Missing or conflicting selected-file inputs` or `Missing or conflicting Compose inputs`. The line names the keys that are missing, still `replace-me`, not in the right format, or also set to another value in your shell | `quick-start.md` | Install and start Agenta, steps 3 and 4. For `AGENTA_RUNNER_DAYTONA_API_KEY`, see `agents/daytona.md` |
| `Cannot resolve Compose configuration`. `run.sh` hides the cause. Run `docker compose -f <compose file> --env-file <env file> config --quiet` to see it, with one `-f` for each file that `run.sh` lists under `Compose files` | `quick-start.md` | Install and start Agenta |
| The API does not start after an upgrade | `upgrade-and-migrate/upgrading.md` | The section for your version |
| `error gathering device information while adding custom device "/dev/fuse"` | `agents/run-agents-locally.md` | Troubleshooting |
| `AGENTA_RUNNER_TOKEN is required`, or another error at runner startup | `reference/configuration.md` | Startup validation |
| `AGENTA_SERVICES_INTERNAL_URL` is named in a startup error | `reference/configuration.md` | Agenta services |

## The app or a run fails

| Error text or symptom | Page | Section |
|---|---|---|
| Behind a proxy, redirects go to `http://`, or sign-in loops | `deploy/deploy-remotely.md` | Redirects Come Back as HTTP Behind a Reverse Proxy |
| After an upgrade past 0.133.9, webhooks, model calls or MCP servers fail or time out on a server that reaches the internet only through an outbound proxy | `upgrade-and-migrate/upgrading.md` | Upgrading past 0.133.9: calls to user-entered addresses connect directly |
| After an upgrade past 0.133.9, traces of agent runs on the Pi harness show no agent steps, and the public address uses plain HTTP or is private | `upgrade-and-migrate/upgrading.md` | Upgrading past 0.133.9: calls to user-entered addresses connect directly, item "Trace export from the runner" |
| `could not find runner CLI at /app/runner/src/cli.ts` | `reference/configuration.md` | Troubleshooting, under Agent runner |
| A run fails with `401` from the runner | `reference/configuration.md` | The API cannot reach the runner, or the runner rejects its calls |
| Stop does nothing, or `cancel: no runner internal_url/token configured` | `reference/configuration.md` | Stop does nothing, and minutes later the run is closed |
| `record log is unreadable; cannot rebuild the conversation`, or the agent forgets earlier turns | `deploy/deploy-remotely.md` | Agent Runs Fail With `record log is unreadable` |
| A mounted login works as if you never logged in | `agents/use-your-own-subscription.md` | 2. Check that the runner can read it |
| A mounted login works, then stops about a day later | `agents/use-your-own-subscription.md` | 3. Mount the login into the runner. Mount the real directory, not a copy |
| `The agent could not use the mounted Pi login directory` | `agents/use-your-own-subscription.md` | 2. Check that the runner can read it, and 3. Mount the login into the runner. The mount must be `rw` |
| Local sandbox: files are gone in the next turn, or `mount failed` in the runner log | `agents/run-agents-locally.md` | Working directories do not persist across turns |
| Local sandbox: a run fails with `Required local mount isolation unavailable`, or the runner log shows `per-session mount isolation OFF` | `concepts/sandbox-isolation-and-security.md` | What local runs share with each other |
| Daytona: files are gone in the next turn, `The agent's files could not be attached in the command sandbox`, or `mount SKIPPED`, `remote mount failed`, `remote mount not alive` or `drive could not be mounted` in the runner log | `agents/daytona.md` | 4. Make the store reachable from the sandbox |
| Daytona: any other error | `agents/daytona.md` | Troubleshooting |
| `Services unavailable.` or `Services request timed out.` | This file | A chat does not continue |
| Any other error of an agent run | `reference/networking.md` | Agent run errors |

## A chat does not continue after an approval or a second message

**Symptom.** A chat starts, but it stops after you answer an approval or send a second message. Or a
chat does not start, or schedules and evaluations fail.

**Cause.** The API or a worker cannot reach the `services` container. Search the three logs:

```bash
docker compose -p agenta-oss-gh logs api worker-streams worker-queues | grep -E 'cannot reach (the services container|AGENTA_SERVICES_URL)'
```

The line contains `host=` and `port=`, the address that the container called.

- **The host is your public name.** The containers cannot open the public address, for example
  because only a VPN or a private DNS knows it. The browser still can, so the rest of the app works.
- **The host is an internal name.** The value has a wrong host or port, or the `services` container is
  down.
- **The line names `AGENTA_SERVICES_URL`.** The version is 0.133.9. It always calls the public
  address. Upgrade, or follow the page below.
- **There is no such line.** Check the version first. Versions before 0.133.9 have the same limit but do
  not log it. On a newer version, an access gateway in front of the public address can answer the call
  and ask for a sign-in. Step 3 of the sanity check in [test.md](test.md) then does not print
  `{"status":"ok"}`.

**Fix.** Remove your own `AGENTA_SERVICES_INTERNAL_URL` from the env file, so the default
`http://services:8080` applies. Run your `run.sh` command again and repeat step 3 of the sanity check.
For a private network, an access gateway, Kubernetes, or a version up to 0.133.9 (which does not have
this setting), see https://agenta.ai/docs/self-host/reference/networking.md, section "Private
networks and access gateways".

## `Mount storage backend is not configured`

**Symptom.** The API returns `503` with this text, or files do not persist between runs.

**Cause.** The API has no file store. The `AGENTA_STORE_*` variables are empty, or the Compose file is
older than the bundled store.

**Fix.** For the bundled store, set `AGENTA_STORE_SIGNING_KEY=replace-me` in the env file if it is
empty. Then run step 4 of https://agenta.ai/docs/self-host/quick-start.md, which generates the store
keys, and start the stack again. For an external S3 store, see
https://agenta.ai/docs/self-host/reference/configuration.md, section "Store (durable object store)".

## `The agent could not enforce its permission policy`

**Symptom.** A run with the Pi harness stops with this text.

**Cause.** The runner installs a small component into a Pi directory for each run. It could not install
it, so it stopped the run instead of running tools without your policy. The runner log has the cause:
`pi extension bundle missing` means that the image does not contain the component, and
`pi extension install skipped` means that the runner could not write the file, and the rest of the line
gives the reason, for example a full disk.

**Fix.** Use the published runner image. If you build the image, build it from the Dockerfile in
`services/runner/docker/`, which adds the component.
