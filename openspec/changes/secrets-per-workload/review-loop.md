<!-- review-loop: design=2c49403cfc21 lenses=simplify,naming,security,correctness -->

**Review loop result** for design `2c49403cfc21`, checked against the built change, 3 rounds and one fix check.

| Lens | Round 1 | Round 2 | Round 3 | Fix check |
| --- | --- | --- | --- | --- |
| Simplify | Medium | Medium | Low | |
| Naming | Medium | Low | Low | |
| Security | Medium | Medium | Medium | Low |
| Correctness | Medium | Medium | Medium | Low |

**Fixed:**
- The default key lists are stated once, in the requirements, and no longer copied into the design.
- One name for each thing: workload, key, variable, key list, container, operator-setting failure, required-key failure.
- New requirements for controls that the change has: no volume of the platform Secret apart from one public certificate, no value of an unlisted key outside a variable, no permission to read Secrets through the Kubernetes API, and the Compose rules for namespaces, privileges, host paths and volumes.
- The limits are stated: the bundled database subchart, an operator-owned service account, a copy of a value in another Secret, and what the switch does and does not turn off.
- Three wording fixes from the fix check were applied after it. They were not reviewed again.

**Left on purpose:**
- This change does not decide when the switch `secretAccess.enforce` goes away.
- The design gives no file and line references for the behavior before the change.
- Tasks 4.2 to 4.4 are open: tests that the requirements name and that the change does not have yet.
