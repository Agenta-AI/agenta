## 1. API

- [ ] 1.1 Remove the public mounts of the admin and maintenance routers, `require_admin` and
      `verify_access_token`. Answer 404 for every admin path on the public port.
- [ ] 1.2 Remove the readers of `request.state.admin` and the log value `auth_key`.
- [ ] 1.3 Refuse a token without a key id, and treat a stored run without one as ended.
- [ ] 1.4 Refuse to start while `AGENTA_AUTH_KEY` is set.
- [ ] 1.5 Remove `env.postgres.advisory_lock`.

## 2. Hosting

- [ ] 2.1 Compose: lists, env examples, and the check in `run.sh`.
- [ ] 2.2 Helm: values, schema, templates, secret lists, notes and examples.
- [ ] 2.3 Helm: `usePasswordFiles: false`, and the refusal of a shared Secret that the
      database mounts whole.
- [ ] 2.4 Railway: scripts and template; remove a leftover key from each service.
- [ ] 2.5 Workflows.

## 3. Docs and tests

- [ ] 3.1 Upgrade note, configuration reference, deployment pages, admin API page.
- [ ] 3.2 The upgrade commands in the web app.
- [ ] 3.3 Unit tests of the API; chart, Compose and Railway tests.
