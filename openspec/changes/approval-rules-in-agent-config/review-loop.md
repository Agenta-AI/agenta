<!-- review-loop: design=da63b319d6b9 lenses=simplify,naming -->

**Review loop result** for this design at repo commit `7866b1dabd` (release/v0.133.1), 3 rounds.

| Lens | Round 1 | Round 2 | Round 3 |
| --- | --- | --- | --- |
| Simplify (Codex) | Medium | High | Medium |
| Naming (Codex in rounds 1 and 2, Opus in rounds 1 and 3) | Medium | Low | Medium |

Every finding was fixed in the spec. The round 3 fixes were not reviewed again, because the loop stops after three rounds.

**Fixed:**
- The Agenta tools form keeps only the tools a person edits, so a checkbox change made while the form is open survives a Save.
- The merge modes have one naming scheme: `replace`, `override`, `extend`. `editable` becomes a map from path to merge mode.
- The `override` path uses the change-set item key: `parameters.agent.tools.agenta_tools.tools`.
- The set of builder ops that are not Agenta tools is named `ADDITIONAL_BUILDER_AGENT_TOOLS` in the code. It was first named `BUILDER_AGENT_ONLY_TOOLS`, and the code review renamed it, because two of its ops are also open to normal agents.
- New error codes: `static_item_not_editable` for an item that belongs to the builder, `static_item_name_reserved` for a project item with the reserved prefix, and `agenta_tool_not_allowed` for a normal agent that lists a builder-only op.
- A glossary defines approval rule, harness rule, Agenta tool, code-owned item and merge mode.
- The checkbox matches a tool by the keys of the agent's own `agenta_tools` entry, so it needs no separate list of tools.
- The pane is labeled "Configuration", and Advanced shows only its Agenta tools part.
- Credentials get a key (`binding.name`) in the shared change-set key function.
- Key collisions after a release cannot happen. In the tools list, ownership goes by entry type. In skills and MCP servers, code-owned items use the reserved prefix `builder-`, and in credentials `BUILDER_`, which means one builder skill is renamed.

**Left on purpose:** the card label "Always auto-approve" and the slash command label "Always allow" stay different. Changing user-facing text is outside this change.
