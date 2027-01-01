<!-- review-loop: design=7cd08e9463e9 lenses=simplify,naming -->
# Design review

Base 14d8d22405. The first round found that the user identifier and email had no explicit mapping. Both derive from the Agenta user ID. The second round identified the initial membership exception. The two callers now share a transaction helper and clear access caches after commit.

In round three, Codex rated simplicity and naming Low. Opus rated naming Low. The design names the one-time operation create_local_owner and covers remote signup and organization creation by an existing user.
