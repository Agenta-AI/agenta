## ADDED Requirements

### Requirement: File access
The store SHALL keep file data and metadata consistent within a bucket and key.

#### Scenario: Read a file
- **WHEN** a caller writes bytes and reads or stats the key
- **THEN** size and unquoted ETag agree with the write and the read returns the original bytes

#### Scenario: Bound a read
- **WHEN** the object exceeds max_bytes
- **THEN** raise StoreObjectTooLarge after buffering at most max_bytes + 1 bytes

#### Scenario: Missing key
- **WHEN** a read or stat targets a missing key
- **THEN** raise MountFileNotFound

### Requirement: Listing and deletion
The store SHALL match literal prefixes and keep sibling folders separate.

#### Scenario: Resume a page
- **WHEN** a caller supplies start_after
- **THEN** return at most max_keys keys in lexical order strictly after the cursor and check at most one extra entry to indicate whether more remain

#### Scenario: Inspect a folder
- **WHEN** a caller requests a bounded shallow listing
- **THEN** count immediate files and subfolder prefixes together and skip the folder's own marker

#### Scenario: Remove files
- **WHEN** the service deletes named keys or a slash-terminated folder prefix
- **THEN** leave other keys intact and return the requested deletion count

### Requirement: Conditional mutation
The store SHALL honor create and ETag conditions.

#### Scenario: Competing creates
- **WHEN** callers create the same absent key concurrently
- **THEN** one succeeds and the other receives false from put_object_if_absent or StorePreconditionFailed from conditional put_object

#### Scenario: ETag check
- **WHEN** if_match differs at the write or delete check
- **THEN** raise StorePreconditionFailed with the current ETag or None for absence and leave the file unchanged

### Requirement: Independent credentials and setup
The service SHALL use an explicit credential signer for scoped access.

#### Scenario: File-only storage
- **WHEN** no signer is supplied
- **THEN** signing raises MountStorageUnavailable and file operations remain available

#### Scenario: S3 deployment
- **WHEN** the API and workers construct storage
- **THEN** preserve existing configuration, mount scope, expiry and read-only restrictions and run bucket setup and retention only on configured API startup
