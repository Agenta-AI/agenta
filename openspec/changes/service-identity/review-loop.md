<!-- review-loop: design=6e2913b98f18 lenses=simplify,naming -->

**Review loop result** for design `6e2913b98f18` on repo commit `29b9e6f994` (origin/main), 3 rounds. The review also covered the edits to `docs/design/sharing-program/CONTRACT.md` (version 7) and `openspec/changes/personal-project-and-doors/`.

| Lens | Final rating |
| --- | --- |
| Simplify (Codex) | Low |
| Naming (Opus, round 3) | Medium, all findings fixed after the round and not reviewed again |

**Fixed:**
- The conversion reads the creator's project role with the membership rule that both editions use today. The OSS organization-role branch is gone, and a new requirement covers the role of a converted account.
- The Naming section records the shipped `user` fields that now hold an actor id (a user id or a service account id). One `/m` resolver turns an actor id into a name.
- A service account's `acting_user_id` is its own id, so a service-key run has an acting user. The approval constant is renamed, because a service key is not a person.
- The permissions are the catalog pair `VIEW_SERVICE_ACCOUNTS` and `EDIT_SERVICE_ACCOUNTS`.
- The new routes use `{service_account_id}` and `{key_id}`, and key items use `expires_at`. The key list field is `api_keys`.
- The design records why a service account has no slug, flags, tags or meta.
- `personal-project-and-doors` no longer has the `source` field, the D1 type block, the D1 open questions, or a dependency of the doors on `service-identity`.
- The proposal lists CONTRACT sections 3, 4, 6, 7 and 14.

**Left on purpose:**
- A shared human-id accessor for every caller was rejected. It adds code, the three handlers that read `users` by `user_id` are listed in task 3.4, and new code reads the principal kind.
- A new name for converted accounts was rejected. The copy stays "API keys of ..."; on 2026-12-01 the owner set it to "API keys of {email}".
- Owner decisions Q1 to Q4 (2026-12-01) were added after the loop: private default with the visibility field kept; `VIEW_SERVICE_ACCOUNTS` for every default role and `EDIT_SERVICE_ACCOUNTS` for owner and admin; deleting a key does not stop work; `VIEW_API_KEYS` and `EDIT_API_KEYS` in every default role. These decision edits after the loop are not reviewed.
