## 1. Regression plan

- [x] 1.1 Run the parent contract on S3 and reuse its fixture on disk. Check missing keys, metadata, folder markers, a with a/b and ab, literal wildcard characters, ordering, shallow limits, page continuation and bucket isolation.
- [x] 1.2 Write failing tests first. Race independent clients on create, replace and delete. Interrupt a writer before commit. Reopen and inspect contents, versions and cleanup of unreferenced content files.
- [x] 1.3 In parallel, prepare separate disposable roots and outside sentinel files. Exercise absolute, drive, network, traversal and link cases. Check missing index, bounded I/O and safe cleanup.
- [x] 1.4 Exercise mount writes, reads, listings, deletes, credential refusal and attachment upload, download and failed upload cleanup without S3.

## 2. Delivery

- [x] 2.1 Implement only the local adapter against the reviewed parent.
- [x] 2.2 Verify the API build, default S3 and disabled startup regressions. Run Ubuntu integration checks and document native platform gaps.
- [ ] 2.3 Complete code and security reviews. Verify the stacked diff and record evidence and CI results.
