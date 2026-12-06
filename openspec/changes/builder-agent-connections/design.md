# Design

## Context

`static_editable` gives each builder editable path a merge mode. An `extend` list keeps the code's items and adds the project's after them. Code items and project items never share a key: tool entries are owned by type, and the other lists reserve a key prefix for code items.

## Decisions

1. **Drives are one more `extend` list.** The reserved prefix is `__ag__`: users never create an `__ag__` drive slug, and the builder's own drive is `__ag__builder__learning`. No new merge logic is needed.
2. **Only project drives go through `reject_unusable_agent_drives`.** The builder's own drive is created at its first run, so a check of the merged list would refuse every commit before that run. The build check on the merged data still runs `validate_agent_drives` (count, repeats, shape). The builder has no access row, so it counts as a shared agent and takes only shared drives.
3. **Ask or deny for project integrations and MCP servers.** An unset permission is refused because it falls back to the run's default, which may allow. Only new or changed items are checked, so an item stored before the rule keeps saving.
4. **One error with a reason.** `static_item_not_allowed` covers the three refusals, so a client handles one code.
5. **Embed checks stay as the committing caller.** A new skill embed is resolved as the caller (the existing reserved-prefix check). An embed that does not resolve is stored as sent, as before, so a private skill leaks nothing. A resolved embed with no name is `not_a_skill`; a resolved name that another stored item of the list has is `duplicate`. Stored embeds are not resolved again.
6. **The builder chat grants only Agenta tools.** `Always auto-approve` writes `allow`, which the server refuses on project integrations and MCP servers, so the box is not offered for them.

## Risks

- A stored embed and a new embed of the same skill under different references are not caught (decision 5).
- A project that stored an `allow` item before this change keeps it until it edits that item.
