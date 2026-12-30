## 1. API

- [x] 1.1 Take the refresh window from the server clock and claim each minute once.
- [x] 1.2 Move the eight cron scripts to the private address and the maintenance key.

## 2. Hosting (can run in parallel with 1)

- [x] 2.1 Compose: maintenance key and private address on cron, old key removed.
- [x] 2.2 Helm: the same, the required-key check of the cron list.
- [x] 2.3 Railway: second port of the API, maintenance key and private address on cron, old
      key removed, the CI admin key for previews.

## 3. Tests and docs

- [x] 3.1 Runners and fixtures read `AGENTA_ADMIN_KEY`.
- [x] 3.2 The live test of the trigger sessions waits for the stack's own cron.
- [x] 3.3 Configuration reference, Kubernetes, Railway and upgrade pages, contributor docs.
- [x] 3.4 CI workflows pass the admin key.

## 4. Later release (not in this change)

- Remove the admin routes from the public port.
