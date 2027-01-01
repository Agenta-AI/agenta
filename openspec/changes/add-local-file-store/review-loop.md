<!-- review-loop: design=9b1bb9305fdc lenses=simplify,naming -->
## Design review

Base commit 850a67245b. Three rounds.

| Review | Final risk |
| --- | --- |
| Simplicity | Low |
| Naming | Low |

The design separates literal keys from filesystem paths, limits recovery to process exit and specifies the shared errors. The service receives a bucket label and no credential signer. The service constructor matches the parent protocol.
