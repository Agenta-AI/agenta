<!-- review-loop: design=2d52443e0800 lenses=simplify,naming -->

**Review loop result** for design `2d52443e0800` (repo commit `24966bcec21847eefc6ec864b16271a64a8908b1`), 5 rounds.

| Lens | Final rating | Last full round |
| --- | --- | --- |
| Simplify | Low | 3 |
| Naming | Low | 2 |
| Security | Low | 5 |

**Fixed:** which master keys are accepted, the start check, the rule for a new data key, the exact binding of a value, the answers of the key service, webhook delivery at send time, the stay of the old reader, the way back, the names of the column and the command.

**Left on purpose:** one unreadable row does not keep an organization in the old format, because the row was unreadable before. A change of the KMS key goes through the local master key, because it is rare and needs no extra code.

**Note:** small text corrections after round 3 were checked by the security lens only. The security lens ran with one model.
