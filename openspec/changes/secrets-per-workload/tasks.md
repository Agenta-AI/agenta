# Tasks

Checked tasks are built on the change branch. Open tasks are in section 4.

## 1. Chart key lists

- [x] 1.1 Add `secretAccess.enforce` and `secretAccess.keys.<workload>` to `values.yaml` and `values.schema.json`
- [x] 1.2 Add the filter and apply it in every workload template
- [x] 1.3 Add the connection-string rule to the filter
- [x] 1.4 Fail the render for an unlisted key in `extraEnv`, `envFrom`, `agentRunner.providers.daytona.apiKeySecretRef` and a connection string in `env` or `extraEnv`
- [x] 1.5 Fail the render for a missing required key (runner token, `POSTGRES_PASSWORD` for supertokens, Turnstile secret for api)
- [x] 1.6 Show a warning in `NOTES.txt` when `enforce` is false
- [x] 1.7 `tests/test_secret_lists.py`: exact sets per workload, must-fail cases, enforce off

## 2. Default lists for services, web, api and the workers

- [x] 2.1 Services list: three keys and the model provider keys
- [x] 2.2 Web list: drop `AGENTA_AUTH_KEY`, `AGENTA_CRYPT_KEY` and `SUPERTOKENS_API_KEY`
- [x] 2.3 Api list: drop the model provider keys; test that API code reads none
- [x] 2.4 Worker lists: add `AGENTA_RUNNER_TOKEN`; give the workers the runner address

## 3. Compose

- [x] 3.1 `api-environment.yml` and `web-mobile-environment.yml`; the containers extend them and drop `env_file`
- [x] 3.2 Each other container names its own variables
- [x] 3.3 Remove the Docker socket mount from the api-image containers of the SSL file
- [x] 3.4 `tests/test_compose_secret_lists.py`, run by CI workflow 12, with the rules that keep one container away from another's variables

## 4. Release

- [x] 4.1 Docs: Kubernetes production page, configuration reference, upgrade page for Helm and Compose
- [ ] 4.2 Chart test: read Secret volumes (with the Redis certificate on) and reads of the bundled database Secret; fail for a pod that reads the platform Secret and has no expected set; assert that the chart holds no Role or binding for a workload's service account and that the chart's service account does not mount its token
- [ ] 4.3 Chart test: both workers have the runner address; expected connection strings for web and the runner
- [ ] 4.4 Compose check: cover the containers whose name starts with a dot in the dev files; refuse a nested empty default for the runner address; refuse `cap_add`, `devices` and `security_opt` outside the runner
- [ ] 4.5 Rebase the change branch on the newest release tag and run the chart suite and merged Compose checks. Include startup, authenticated cron, provider call, write-only grant and upgrade fixtures with encrypted records and EE Redis locking
- [ ] 4.6 Deploy to a test stage and check, by name, the keys that each workload reads. Verify startup, both worker jobs, authenticated cron, provider calls, write-only grants and an upgrade that preserves an encrypted record
- [ ] 4.7 Open the pull request
- [ ] 4.8 Enforce selected-file precedence in Compose before interpolation and migration. Test different dummy keys, absent entries, empty exports, equal and unset exports, names-only errors and final API, worker and Alembic values.
- [ ] 4.9 Implement the required-key matrix for API, both workers, services, cron, Alembic, SuperTokens init and main and runner clients. Keep the check-api-key init on rebase and validate API_KEYS in init and main. Give the port probe no credentials. Replace permissive narrowing tests. Omit each required entry separately with enforcement on and off. Cover disabled workloads and supported external sources.
- [ ] 4.10 Gate Helm hooks, Compose startup and automatic migrations on resolved required inputs. Test generated, existing and external Secrets, inaccessible, absent, empty and optional references, mismatched shared values, URI components and aliases. Report names only.
- [ ] 4.11 Require both Turnstile lists and nonoptional references when configured. Test site-only, secret-only, missing existing entry, each shortened list, enabled token acceptance and rejection, and disabled sign-in in Helm and Compose.
- [ ] 4.12 Document and test residual Compose grants including cron and the bundled PostgreSQL mount. Show database-only Secret options where supported and external database isolation.
- [ ] 4.13 Follow-up: replace web presence checks for SendGrid, Composio, OAuth including Apple and Turnstile with public flags. Remove raw grants and verify only public configuration reaches the web server and browser.
- [ ] 4.14 Keep independent approved lists and effective reads. Check merged Compose models for every supported edition and profile with distinct dummy values, missing inputs, wrong destinations and aliases including API_KEYS.
- [ ] 4.15 Reject missing or filtered enabled Daytona credentials even with enforcement off. Test listed and external sources and update upgrade guidance.
- [ ] 4.16 Document and rehearse recovery before and after migration for Helm and Compose. Verify saved release inputs, database recovery, write suspension, compatibility, reconciliation, restored access risks and all recovery checks in design.md.
