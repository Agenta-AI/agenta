<!-- review-loop: design=e009335c378e lenses=simplify,naming -->
## Design review

The reviewers checked the design against 14d8d22405 in six rounds.

| Round | Simplicity | Naming |
| --- | --- | --- |
| 1 | Medium. Use one setting for worker defaults and retain webhook delivery. | Medium. Distinguish public operations from session features and name each enforcement setting. |
| 2 | Medium. Skip scheduled jobs that call disabled endpoints. | Low. Keep the existing workflow data rules. |
| 3 | Medium. Exclude invocation history and its service. | Medium. Specify the simple, preview and environment routes. |
| 4 | Low. Document the lack of trace pricing updates. | Low. The revised operation and route names are clear. |
| 5 | Low. Check trace details and tool durations together in chat. | Low. Name the operations and the scheduled deletion route. |
| 6 | Low. The shorter wording preserves the startup and quota checks. | Low. The names and contracts are unchanged. |

The fourth round verified the route exclusions and operation discovery. The self-hosting guide covers the usage limitation.
