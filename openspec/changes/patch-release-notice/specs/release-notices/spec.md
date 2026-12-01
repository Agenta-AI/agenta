## ADDED Requirements

### Requirement: Entries list their patch versions

Each `improvements` or `fixes` line of a changelog entry SHALL be able to name the patch it came with in a field `since`. A minor's entry SHALL list every patch version of that minor in a field `patches`, also a patch with no user-visible lines. The generator SHALL write the patch versions of each release into a field `patches`, newest first, and `since` on each line. A patch with its own entry (a security fix) SHALL NOT be listed in another release's `patches`.

#### Scenario: A minor with two patches

- **WHEN** the entry tagged `v0.132.0` has `patches: [v0.132.1, v0.132.2]`, one fix with `since: v0.132.1` and one improvement with `since: v0.132.2`
- **THEN** `changelog.json` has the release `v0.132.0` with `"patches": ["v0.132.2", "v0.132.1"]`, and the two lines carry their `since`

#### Scenario: An entry without the new fields

- **WHEN** no entry uses `patches` or `since`
- **THEN** the generated `changelog.json` is byte for byte the same as before the change

#### Scenario: Two entries share a minor version

- **WHEN** two entries are tagged `v0.132.0` and each names different patches
- **THEN** the release `v0.132.0` lists the union of both lists, newest first

### Requirement: The generator rejects bad patch data

The generator SHALL fail with the entry file name when a patch version (in `patches` or in a `since`) is not a later patch of the entry's minor or is not written plainly (for example `v00.132.1`), when a patch version is the version tag of another entry, when a patch version is listed in the `patches` of more than one entry, or when a merged release has more than 50 items in `features`, `improvements`, `fixes` or `patches`.

#### Scenario: A patch of another minor

- **WHEN** a line of the entry tagged `v0.132.0` has `since: v0.133.1`
- **THEN** `generate:releases` and `check:releases` fail and name the file

#### Scenario: A security patch listed as a patch

- **WHEN** an entry is tagged `[v0.132.2, security]` and a line of the minor's entry has `since: v0.132.2`
- **THEN** the generator fails

#### Scenario: A list over 50

- **WHEN** the merged release `v0.132.0` has 51 improvements
- **THEN** the generator fails, so no app receives a release it would drop

### Requirement: The feed copy wins when it names a newer patch

When the bundled list and the feed both have a release with the same id, the app SHALL use the feed copy if its newest version (the highest of `id` and `patches`) is above the bundled copy's newest version, and the bundled copy otherwise. When the feed copy replaces a bundled copy that has `securityFix`, the release SHALL keep `securityFix`.

#### Scenario: A feed copy without the security flag

- **WHEN** the image bundled `v0.131.0` with `securityFix: true` and the feed has `v0.131.0` with `patches: ["v0.131.1"]` and no flag
- **THEN** the release list holds the feed copy with `securityFix: true`, and an instance on `v0.130.5` still sees it as its security release

#### Scenario: A new patch after the image was built

- **WHEN** the image bundled `v0.132.0` with no patches and the feed has `v0.132.0` with `patches: ["v0.132.1"]`
- **THEN** the release list holds the feed copy, with the patch and its lines

#### Scenario: A feed that lags behind the image

- **WHEN** the image bundled `v0.132.0` with `patches: ["v0.132.2", "v0.132.1"]` and the feed has `v0.132.0` with `patches: ["v0.132.1"]`
- **THEN** the release list holds the bundled copy

### Requirement: Bad patch fields never drop a release

The app SHALL drop a `patches` field that is not a list of at most 50 later patches of the release's minor, and SHALL drop a `since` field that is not a version, and SHALL keep the release in both cases.

#### Scenario: Patches of another minor in the feed

- **WHEN** a feed release `v0.132.0` has `patches: ["v0.133.1"]`
- **THEN** the app keeps the release without `patches`

#### Scenario: Old apps read the new feed

- **WHEN** an app released before this change reads a feed release with `patches` and `since`
- **THEN** it keeps the release and ignores both fields

### Requirement: Not-installed versions include patches

The app SHALL compute the versions above the running version from release ids and their `patches`, newest first, each listed once and paired with the release whose notes cover it. A version that has its own entry SHALL be paired with that entry's release. On cloud, and without the feed, the list SHALL be empty.

#### Scenario: A patch of the running minor

- **WHEN** the instance runs `v0.132.0` and the list has `v0.132.0` with `patches: ["v0.132.2", "v0.132.1"]`
- **THEN** the not-installed versions are `v0.132.2` and `v0.132.1`, both paired with the release `v0.132.0`

#### Scenario: Cloud

- **WHEN** billing is on and the feed names newer patches
- **THEN** the not-installed versions are empty, and no update row, dot or upgrade box shows

### Requirement: The update row and the upgrade box name the newest version

The help menu update row and the upgrade box SHALL name the newest not-installed version and count the not-installed versions, and the update row SHALL open the "What's new" window on the release paired with that version.

#### Scenario: Only a patch is not installed

- **WHEN** the instance runs `v0.132.0` and `v0.132.1` is the only not-installed version
- **THEN** the help menu shows "New patch version: v0.132.1" with "1 release behind" and a grey arrow
- **AND** clicking it opens the notes of `v0.132.0`, whose upgrade box says "You run v0.132.0. The latest release is v0.132.1."

#### Scenario: A minor and its patches are not installed

- **WHEN** the instance runs `v0.131.3` and the list has `v0.132.0` with `patches: ["v0.132.2", "v0.132.1"]`
- **THEN** the row shows "New minor version: v0.132.2" with "3 releases behind", the upgrade box names `v0.132.2` as the latest and says "3 releases are not installed", and only the `v0.132.0` row is tagged "Not installed"

### Requirement: The update dot shows for a minor or a security fix

The dot on the help icon SHALL show only when a newer minor or a security fix is not installed.

#### Scenario: Only patches are not installed

- **WHEN** the newest not-installed version has the running major and minor and no not-installed version is a security fix
- **THEN** the help icon shows no dot, and the update row still shows in the menu

#### Scenario: A security fix on a patch is not installed

- **WHEN** the instance runs `v0.132.0` and the security entry `v0.132.2` is in the list
- **THEN** the dot shows in the security color

### Requirement: The window opens by itself only for a minor

The "What's new" window SHALL open by itself only when the bundled list has an unseen entry of a minor release (patch number 0), and SHALL open on the newest such release.

#### Scenario: A security entry on a patch

- **WHEN** the only unseen entry is tagged `[v0.132.2, security]`
- **THEN** the window does not open by itself

#### Scenario: A minor and a newer security entry are unseen

- **WHEN** `v0.132.0` and the security entry `v0.132.2` are both unseen
- **THEN** the window opens on `v0.132.0`, and closing it marks both as seen

### Requirement: Patch lines show their version

The "What's new" window SHALL show the `since` version in a small chip after the text of each line that has one, and the docs entry page SHALL show each patch line once, under a "Since this release" section with one folded group per version, newest first.

#### Scenario: The What's new window

- **WHEN** a fix of `v0.132.0` has `since: v0.132.1`
- **THEN** the fix shows a "v0.132.1" chip after its text

#### Scenario: The docs page

- **WHEN** the entry `v0.132.0` has two lines without `since` and one with `since: v0.132.1`
- **THEN** the page shows the two lines under "Improvements" and "Fixes", then "Since this release" with a folded "v0.132.1" group holding the third line, and no line shows twice

#### Scenario: A patch without lines on the docs page

- **WHEN** the release lists `v0.132.2` in `patches` and no line has `since: v0.132.2`
- **THEN** the docs page shows no block for `v0.132.2`
