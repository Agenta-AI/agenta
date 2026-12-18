# Secrets per workload in the chart and in Compose

## Why

Each workload of a deployment should hold only the secrets that its code reads. Before this change, several workloads of the Helm chart share one environment block, and most Compose containers load the whole env file. A workload then holds keys it never uses, and a new key reaches every workload without anyone choosing that.

## What Changes

- The chart has one key list per workload, in `secretAccess.keys.<workload>`. A key list names the keys of the platform Secret that the workload may read.
- The chart filters what it renders. A workload gets no key outside its key list.
- A connection string follows the password it contains. A workload without the password key gets no connection string for that store.
- The render fails when an operator setting gives a workload a key outside its key list. The settings are `extraEnv`, `envFrom`, `agentRunner.providers.daytona.apiKeySecretRef`, and a connection string in `env` or `extraEnv`. One switch, `secretAccess.enforce: false`, turns this failure off for one release.
- The default key lists are narrow. Services and web get only keys on their own short lists. The workers get the runner token. Cron gets only `AGENTA_AUTH_KEY`. The migration job gets three keys.
- Model provider keys stay with the workload that reads them. On a self-hosted install that is services. The api no longer gets them.
- In Compose, each container names its own variables. No container loads the env file whole.
- A CI check compares every Compose file with the chart key lists.
- In Compose, only the traefik container mounts the Docker socket.
- **BREAKING** for operators: an upgrade fails at render time when their values give a workload a key outside its key list. An operator who passed an extra variable to a Compose container through the env file must now name it in an override file. The switch gives one release of time for the first case, but not for the runner's Daytona setting or a missing required key. The upgrade page describes both cases.

## What does not change

- The platform Secret stays one document. Its split into one Secret per workload is a later change.
- All workloads keep the service account they have today. One service account per workload is a later change.
- The values of the secrets, the env file as the one source of Compose values, and the names of the variables do not change.
- Other credentials that the api image reads from the Compose env file (payment, chat channels, the license key) still reach every container that runs the api image.

## Capabilities

### New Capabilities

- `workload-secret-keys`: the key list per workload in the Helm chart, the filter, the render failures and their switch, the required keys, and the default key lists.
- `compose-container-secrets`: each Compose container names its own variables, the CI check against the chart key lists, and the rules that keep one container away from the secrets of another (the Docker socket rule among them).

### Modified Capabilities

None.

## Impact

- Chart: `hosting/kubernetes/helm/values.yaml` (`secretAccess`), `values.schema.json`, `templates/_helpers.tpl`, the Deployment and Job templates, `templates/NOTES.txt`.
- Compose: every file under `hosting/docker-compose/{oss,ee}/`, and two new shared files, `api-environment.yml` and `web-mobile-environment.yml`.
- Tests: `hosting/kubernetes/helm/tests/test_secret_lists.py` and `test_compose_secret_lists.py`. CI workflow 12 runs both.
- Docs: the self-host pages for Kubernetes production, configuration and upgrading.
- Operators who deploy with their own values keep their own key lists in their values. The cloud's own values list their keys in the same way.
