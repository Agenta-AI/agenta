<!-- review-loop: design=0f68a73629d6 lenses=simplify,naming -->

**Review loop result** for the design at repo commit `e9546c6fbc`, 4 rounds. Round 4 was one extra round, on request.

| Lens | Round 1 | Round 2 | Round 3 | Round 4 |
| --- | --- | --- | --- | --- |
| Simplify | High | High | Medium | Medium |
| Naming | Medium | Low | Low | Low |

In round 4 the Codex reviewer rated simplify Low from the text alone, and the reviewer with code access rated it Medium. The findings of round 4 are fixed in the text, apart from the item under "Left on purpose". No further round ran, so these last fixes were not reviewed again.

The Codex reviewer could not start its sandbox on this machine. It read the design text and not the code. In each round an Opus reviewer checked the design against the code for the simplify lens and for the naming lens. The table shows the highest rating of each round.

**Changed after round 4, not reviewed:** on 2026-12-30 the results of the install test were added, without the `prompted` events. The install step is gone (D15), one text for a wrong client secret stays (D4), and two shared rules are new: no progress after an answer or during a question (D9), and which approval an answer counts for (D16). The stop text in Linear also changed (D8).

**Fixed after round 4:**

- The rule that one new secret is enough applies to Linear only. Slack and WhatsApp refuse a check without the first secret (D5, task 4.4).
- Agenta stores a connection only when the check passes. "Not installed yet" and "Check approval" have exact conditions (D5, D15, task 0.12).
- The text about a waiting message after a stop matches the code (D8, task 4.5).
- A guard against a repeated approval answer has a task, if the test shows that it is needed (task 0.12).
- The source of the shown app name and address (D2, task 4.2), and the condition of the install button in the proposal.
- The order of the build is in `tasks.md`. The manifest has the `schemaVersion` that Linear's schema requires (D2). Both were added after the review.

**Fixed after round 3:**

- A new signing secret alone does not turn a refused connection on (D5). The shared form accepts one secret (D5, task 4.4).
- A stop after the watchdog released its lock also ends the turn, not only its open questions (D8).
- A turn that waits for two approvals gets a text and no choices (D10).
- `post_received` is called at most once for each message (D10).
- The install link uses a static page. A callback is designed again only if task 0.1 shows that Linear needs it (D15).
- Names, readers of the new fields and the list of tests that can change the design.

**Left on purpose:**

- The step list can miss the last 2 seconds, stops after 20 minutes and stops at the first approval (D9). It is a help, not a record.
- A message that waits in the queue stays there after a stop and runs after the next turn, as today (D8).
- A wrong signing secret is not a stored state (D5). An unsigned public request must not change what the owner sees.
