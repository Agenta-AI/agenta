## 1. Release one: accept

- [x] 1.1 Add `AGENTA_SECRET_TOKEN_KEY` to `api/oss/src/utils/env.py`.
- [x] 1.2 Verify secret tokens through the key table in `api/oss/src/middlewares/auth.py`.
- [x] 1.3 Read `parent_run_signing_key_id` from a run envelope.
- [x] 1.4 Add the start check for the API and both workers.
- [x] 1.5 Compose, Helm and Railway: the key for the API and both workers only, optional.
- [x] 1.6 Runner: the name never reaches a sandbox.
- [x] 1.7 Configuration reference, Kubernetes pages, Railway page, upgrade page.
- [x] 1.8 Unit tests with real tokens; chart, Compose and Railway tests.

## 2. Release two: sign

- [x] 2.1 Carry the deadline and the key id of a run as one value through every caller.
- [x] 2.2 Sign the first token of a run with the new key.
- [x] 2.3 Write `parent_run_signing_key_id` on the envelope of a child run.
- [x] 2.4 Require the key: start check, Compose, Helm.
- [x] 2.5 Docs and upgrade note.
- [x] 2.6 Unit tests for each continuation path; chart and Compose tests.
