<!-- review-loop: design=7fe397a38289 lenses=simplify,naming -->
# Design review

The simplicity and naming reviews rated the design Low in round three on base 14e97edeeb.

The first review found that calling an ETag a version identifier could imply access to retained versions. The contract now specifies comparison with the current ETag. Both read methods remain because the service already uses both signatures.
The signing dependency uses credential_signer to distinguish it from the identity provider URL. FileStore covers only file operations.
