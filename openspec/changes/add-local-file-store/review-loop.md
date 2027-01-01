<!-- review-loop: design=1eb4c0408110 lenses=simplify,naming -->
## Design review

Base commit 0b6f89e3d9. Five rounds.

| Review | Final risk |
| --- | --- |
| Simplicity | Low |
| Naming | Low |

The design separates literal keys from filesystem paths, limits recovery to process exit and specifies the shared errors. The service receives a bucket label and no credential signer. The service constructor matches the parent protocol.
