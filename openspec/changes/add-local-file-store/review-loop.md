<!-- review-loop: design=db7db7c29f00 lenses=simplify,naming -->
## Design review

Base commit 14e97edeeb. Two rounds.

| Review | Final risk |
| --- | --- |
| Simplicity | Low |
| Naming | Low |

The design separates literal keys from filesystem paths, limits recovery to process exit and specifies the shared errors. The service receives a bucket label and no credential issuer. The parent protocol and fixture require integration verification when available.
