## 1. Baseline and tests

- [x] 1.1 Run SeaweedFS against the unchanged API and record configured and disabled startup, drive, attachment and worker results.
- [x] 1.2 Manually exercise FileStoreContract in api/oss/tests/pytest/integration/store/contract.py with file_store and bucket fixtures, unique prefixes and real SeaweedFS. Cover all file scenarios above.
- [x] 1.3 Test signing separately, including missing signer, scoped credentials, read-only policy and configuration forwarding.

## 2. Implementation

- [x] 2.1 Separate the file and credential protocols and inject them into MountsService.
- [x] 2.2 Share S3 construction across all three entrypoints and preserve startup ownership.

## 3. Regression plan

- [x] 3.1 Repeat the baseline and compare responses, bytes, keys, worker access and startup effects.
- [x] 3.2 In parallel, run contract, mount, attachment and retention tests, build the API and review credentials and prefix isolation.

## Running the shared tests

Use a disposable bucket with the existing AGENTA_STORE_* settings. From api, run the storage suite alone to avoid the database fixtures in the parent folder.

```sh
AGENTA_TEST_STORE=1 python -m pytest -o addopts= --confcutdir=oss/tests/pytest/integration/store oss/tests/pytest/integration/store/test_s3.py
```

The S3 tests require explicit opt-in. The default CI run skips them. Each test uses a unique prefix. Discard the bucket after the run because versioned storage can retain deleted objects.
