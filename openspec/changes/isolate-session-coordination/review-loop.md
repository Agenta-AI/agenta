<!-- review-loop: design=070dc9fb17e4 lenses=simplify,naming -->
## Design review

The first review found unclear names for the watcher and turn, incomplete lock scopes and an incorrect description of the order of queued input delivery. The revised design names the core types and the callers that remain outside the interface. The command service keeps database recovery and calls coordination for the Redis cleanup.

| Round | Simplify | Naming |
| --- | --- | --- |
| 1 | Low | Medium (Opus), Low (Codex) |
| 2 | Low | Low |
