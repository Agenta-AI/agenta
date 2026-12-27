## 1. API

- [x] 1.1 Add `AGENTA_ADMIN_KEY`, `AGENTA_MAINTENANCE_KEY`, `AGENTA_API_PRIVATE_PORT` and
      `AGENTA_API_PRIVATE_ROUTES_ON_PUBLIC_PORT_ENABLED` to `api/oss/src/utils/env.py`.
- [x] 1.2 Add the private app, its two route tables, the class dependencies and the
      listener dispatch (`api/oss/src/middlewares/private_port.py`).
- [x] 1.3 Name each maintenance router `maintenance_router` and each admin router
      `admin_router`; split the billing router by class.
- [x] 1.4 Mount both classes on the private app and keep today's mounts on the public app.
- [x] 1.5 Add the start checks (`validate_private_port_keys`).
- [x] 1.6 Write the access line on the private app; add `listener_kind`; write `auth_key`
      for `AGENTA_AUTH_KEY`.

## 2. Hosting (can run in parallel with 1)

- [x] 2.1 Compose: second bind, both keys on `api` only, blank in every other container
      that loads the env file; the dev stacks turn the test-stack setting on.
- [x] 2.2 Helm: private Service, second container port, the admin key Secret, the key
      checks, the refusal of the test-stack setting, the NetworkPolicy rule.
- [x] 2.3 Railway: both keys on the `api` service only; a preview gets its own values.
- [x] 2.4 Runner: both names never reach a sandbox.

## 3. Docs and tests

- [x] 3.1 Configuration reference, Kubernetes page, Railway page, quick start, upgrade page.
- [x] 3.2 Unit tests of the private port and the start checks; chart and Compose tests.

## 4. Later releases (not in this change)

- Release two: the scheduled jobs call the private port with the maintenance key.
- Release three: remove the admin routes from the public port, retire
      `AGENTA_AUTH_KEY`, and refuse an existing shared Secret with the bundled PostgreSQL
      unless `postgresql.auth.usePasswordFiles` is `false`.
