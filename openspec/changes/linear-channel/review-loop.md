<!-- review-loop: design=54e57cf694a3 lenses=simplify,naming -->

**Review loop result** for the design, reviewed at `7a4f97d151`, 4 rounds. This is a new loop after the install test. Round 4 was one extra round, because the text changed after round 3. An earlier loop of 4 rounds reviewed the first version.

| Lens | Round 1 | Round 2 | Round 3 | Round 4 |
| --- | --- | --- | --- | --- |
| Simplify | Medium | Low | Low | Low |
| Naming | Medium | Medium | Medium | Low |

**Changed after round 4:** the text about typed approval answers (D16, one line of `proposal.md`, and the spec `channel-approval-answers`). It describes the final code of the separate pull request and the limit that Mahmoud accepted on 2026-12-30. No review round of this design has read that text, so the marker above still names the text of round 4.

Round 4 had no findings. It checked the text as it was then. Codex and the second reviewer read the design and the code of the first build part and of the pull request for approval answers.

**Fixed in round 1:** a separate field for the order of progress posts (`progress_reopens`), a separate capability for approval answers, the "Thinking…" after an approval, the place where another agent waits, an answer to a closed approval, and a requirement for `stop_shown`.

**Fixed in round 2:** "run" and "turn" have one meaning each.

**Fixed after round 3:** the stop rules and the tool steps work for one run, and the glossary connects "run" with `turn_id`.

**Left on purpose:**

- Typed answers also work in threads that several agents share. People use them there today.
- The field name `accepted_at` stayed in this design review. The review of the separate pull request then renamed it to `shown_at`, because "accepted" can sound like the decision of the person.
- The step list can miss tools (D9), a waiting message stays in the queue after a stop (D8), a wrong signing secret is not a state (D5), and a very quick typed answer can be dropped (D16).
