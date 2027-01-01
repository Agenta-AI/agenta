## ADDED Requirements

### Requirement: Explicit service injection
The API SHALL use local storage only when explicitly injected without a credential signer.

#### Scenario: Local attachments
- **WHEN** a caller uploads an original and reopens the store
- **THEN** the service reads the same bytes without S3 and refuses requests for temporary credentials

#### Scenario: Default construction
- **WHEN** the API starts with existing settings
- **THEN** S3 and disabled storage retain their existing behavior

### Requirement: Atomic writes and conditional changes
The adapter SHALL commit a complete version or preserve the preceding version across process exit.

#### Scenario: Concurrent operations
- **WHEN** independent callers compete to create a key or replace or delete the same version
- **THEN** only one succeeds and stale conditions observe the current version or its absence

#### Scenario: Process exit
- **WHEN** a writer stops before publishing a replacement
- **THEN** reopening returns the prior bytes and reclaims the unreferenced content file

### Requirement: Bounded access
The adapter SHALL preserve the shared file contract for reads, listings and deletion.

#### Scenario: Size limit
- **WHEN** a body exceeds the read limit
- **THEN** the adapter refuses it without loading the complete body

#### Scenario: Folder boundaries
- **WHEN** a caller lists, pages or deletes a folder prefix ending in a slash
- **THEN** it respects exclusive cursors and requested limits and leaves neighboring prefixes and buckets intact

### Requirement: Private storage
The adapter SHALL confine all operations to the storage root.

#### Scenario: Invalid paths or unsafe entries
- **WHEN** input attempts traversal or a storage file is a link
- **THEN** no external content is read, changed or removed
