<!-- review-loop: design=95e0e3ddb741 lenses=simplify,naming -->

**Review loop result** for design `95e0e3ddb741` on repo commit `bc92552de796f5385e520100574e71fd57c0bf00` (release/v0.132.1), 2 rounds.

| Lens | Final rating |
| --- | --- |
| Simplify | Low |
| Naming | Low |

Round 1 rated simplify Medium (Codex), and naming Medium (Opus) and Low (Codex). Round 2 rated both lenses Low with Codex, so the loop stopped.

**Fixed:**
- PR C now stacks on PR B, and the duplicate schema and query task in PR C is removed, because PR C needs the mount schema, the query, the writes and `DriveFormDialog` from PR B.
- The two meanings of `access` are recorded in design.md D0. `Mount.access` is the sharing policy and `drives[].access` is read or read-write. Only `driveVisibility(mount)` reads the policy in the web, and the Settings list filter is labelled "Visibility".
- The web request layer uses "mount" and the view layer uses "drive", as the code already does. The new names are `projectMountsQueryAtom`, `createMount`, `editMount` and `archiveMount`.
- The new workflows method is `fetch_drives_used_by`, so it shares a stem with the `used_by` field and the "Used by" label.
- The spec says "session drive" everywhere. A comment on `MountQuery.session_id` and the API reference say that an absent `session_id` means drives with no session.
- The reason given for the rejected route option in D5 no longer contradicts the chosen route.

**Left on purpose:** nothing. No finding was rejected or deferred.
