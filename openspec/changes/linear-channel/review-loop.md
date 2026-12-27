<!-- review-loop: design=12ec351de295 lenses=simplify,naming -->

**Review loop result** for the design at repo commit `bfb7b42211`, 3 rounds.

| Lens | Round 1 | Round 2 | Round 3 |
| --- | --- | --- | --- |
| Simplify | High | High | Medium |
| Naming | Medium | Low | Low |

The findings of round 3 are fixed in the text. No fourth round ran, so the last fixes were not reviewed again. Four decisions of the approved screen design (AGE-4665) were recorded after round 3. They match what the reviewed text recommended. Later edits aligned the spec with the updated screen design: the text for a missing public address, two possible texts for a wrong client secret, the test for one request to the admin, "Check approval", "Continue" and the page after the approval. No reviewer read these edits.

The Codex reviewer could not start its sandbox on this machine. It read the design text and not the code. In each round an Opus reviewer checked the design against the code for the simplify lens and for the naming lens. The table shows the highest rating of each round.

**Fixed after round 3:**

- A new signing secret alone does not turn a refused connection on (D5). The shared form accepts one secret (D5, task 4.4).
- A stop after the watchdog released its lock also ends the turn, not only its open questions (D8).
- A turn that waits for two approvals gets a text and no choices (D10).
- `post_received` is called at most once for each message (D10).
- The install link uses a static page. A callback is designed again only if task 0.1 shows that Linear needs it (D15).
- Names, readers of the new fields and the list of tests that can change the design.

**Left on purpose:**

- The step list can miss the last 2 seconds, stops after 20 minutes and stops at the first approval (D9). It is a help, not a record.
- A message that waits in the queue still runs after a stop, as today (D8).
- A wrong signing secret is not a stored state (D5). An unsigned public request must not change what the owner sees.
