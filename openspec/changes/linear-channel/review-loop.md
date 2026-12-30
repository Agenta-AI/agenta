<!-- review-loop: design=54e57cf694a3 lenses=simplify,naming -->

**Review loop result** for the design, reviewed at `96344209ed`, 3 rounds. This is a new loop after the install test. An earlier loop of 4 rounds reviewed the first version.

| Lens | Round 1 | Round 2 | Round 3 |
| --- | --- | --- | --- |
| Simplify | Medium | Low | Low |
| Naming | Medium | Medium | Medium |

The two naming findings of round 3 are fixed in the text, and no round has checked these fixes yet. Codex and the second reviewer read the design and the code of the first build part and of the pull request for approval answers.

**Fixed in round 1:** a separate field for the order of progress posts (`progress_reopens`), a separate capability for approval answers, the "Thinking…" after an approval, the place where another agent waits, an answer to a closed approval, and a requirement for `stop_shown`.

**Fixed in round 2:** "run" and "turn" have one meaning each.

**Fixed after round 3:** the stop rules and the tool steps work for one run, and the glossary connects "run" with `turn_id`.

**Left on purpose:**

- Typed answers also work in threads that several agents share. People use them there today.
- The field name `accepted_at` stays. It belongs to the separate pull request, and the text says that it means the message.
- The step list can miss tools (D9), a waiting message stays in the queue after a stop (D8), a wrong signing secret is not a state (D5), and a very quick typed answer can be dropped (D16).
