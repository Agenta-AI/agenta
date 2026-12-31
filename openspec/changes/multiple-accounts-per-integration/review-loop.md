<!-- review-loop: design=f3803c271153 lenses=simplify,naming -->

**Review loop result** for repo commit `d04877e4ca04570ad1805f5b6cd8dadf92b5ce26` (tip of `release/v0.133.1`), 3 rounds.

| Lens | Round 1 | Round 2 | Round 3 (final) |
| --- | --- | --- | --- |
| Simplify (Codex) | Medium | High | Low |
| Naming (Opus r1 and r3, Codex r1 and r2) | Medium, Medium | Low | Medium, then fixed |

The round 3 naming findings were fixed after the last round. No fourth round ran, so those fixes are not reviewed.

**Fixed:**

- The `account` argument goes on `run_tool` only for agents that have an entry with `account`. Every other agent keeps today's `customTools` and session fingerprint.
- `search_tools` gets no `account` argument. Search stays per integration, and hits list `accounts`.
- The approval card display changes only. Approval identity stays `approvedCallKey` over the full arguments. The search-rank key stays `<integration>.<tool>`.
- `connected_integrations` stays plain integration names. The prompt shows the account names.
- At most one `account_source: "user"` entry per integration.
- The policy map key is an opaque policy key. One runner helper reads an entry's integration, and the design lists every reader, including the unscoped search `toolkit_versions` map.
- A glossary separates the new `account` from `account_source`, the provider account ID, the "Shared account" picker labels and `account_choices`. The frontend type and its parameter are renamed to `GatewayConnectionSource` and `source`.
- The commit-diff identity uses the change-set key string.
- Adding `account` to an existing entry changes its key. The builder removes the entry and adds both, and the `ITEM_ALREADY_EXISTS` hint says so.
- Refusals are plain text. An unknown account lists the configured names. An `account` on an integration with no named entries is refused.
- `run_tool` requires `account` whenever the integration's entries are named, not by count. Without this, `omit_unavailable` could leave one named entry that runs as a silent default.
- The prompt tells the model to pass `account` by the same rule, and says that an account refusal may be corrected while a permission refusal may not.

**Left on purpose:**

- Open product question in design.md: may one integration mix a project entry and a `user` entry? A `user` entry has no connection name to prefill `account` from.
- UI labels for the account-name field and the "add another" action are chosen on the canvas (task 5.1), not in the spec.
