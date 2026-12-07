"""Translate a Composio semantic search into the Agenta-native discovery contract.

These are the pure functions behind ``discover_tools``: they take a parsed
``ComposioSearchResult`` plus the project's per-integration connection state and
produce a ``CapabilitiesResult``. No I/O, no provider strings leak to the agent.

The async orchestration (the search call, the cache split, the connection-state
join against ``gateway_connections``) lives in ``ToolsService.discover_capabilities``.
The contract and the Composio→Agenta mapping are documented in
``docs/design/agent-workflows/projects/tool-discovery/design.md``.
"""

import re
from typing import Dict, List, Optional, Set, Tuple

from oss.src.core.tools.dtos import (
    Capability,
    CapabilityConnection,
    CapabilityGuidance,
    CapabilitiesResult,
    ConnectionRequirement,
    DiscoveredAlternative,
    DiscoveredTool,
    GatewaySearchResult,
    ToolCatalogEntry,
    ToolConnectionState,
)
from oss.src.core.tools.providers.composio.dtos import (
    ComposioSearchQueryResult,
    ComposioSearchResult,
)


# A use_case that reads like an event subscription rather than an action. Composio
# has no semantic trigger search (research.md §4), so v1 scopes to action tools and
# flags these for a follow-up trigger subscription (D5).
_TRIGGER_HINTS: Tuple[str, ...] = (
    "listen",
    "trigger",
    "subscribe",
    "subscription",
    "webhook",
    "when a new",
    "when new",
    "whenever",
    "watch for",
    "on new",
    "react to",
    "incoming",
    "is posted",
    "is created",
    "is received",
    "new message",
    "new email",
)

_TRIGGER_CAPABILITY_NOTE = (
    "This use case reads like a trigger (listening for events). discover_tools "
    "covers action tools only; listening needs a trigger subscription, a separate "
    "Agenta setup that is a follow-up. The action tools below can still be attached."
)

_TRIGGER_TOP_NOTE = (
    "One or more use cases look like triggers (listen/subscribe). v1 discovery "
    "returns action tools only — set up event listening via a trigger subscription "
    "separately."
)

# A Composio-style tool slug token: an uppercase toolkit prefix plus an action,
# e.g. SLACK_SEND_MESSAGE. Used to rewrite slugs inside guidance prose.
_SLUG_TOKEN_RE = re.compile(r"\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b")


def looks_like_trigger(use_case: str) -> bool:
    """True when a use_case fragment reads like an event subscription (D5)."""
    text = (use_case or "").lower()
    return any(hint in text for hint in _TRIGGER_HINTS)


def split_composio_slug(
    composio_slug: str,
    toolkits: List[str],
) -> Tuple[str, str]:
    """``GITHUB_CREATE_AN_ISSUE`` + toolkits → ``("github", "CREATE_AN_ISSUE")``.

    Matches the longest known toolkit prefix (so ``slackbot`` wins over ``slack``);
    falls back to splitting on the first underscore when no toolkit matches.
    """
    upper = composio_slug.upper()
    best_prefix: Optional[str] = None
    best_toolkit: Optional[str] = None
    for toolkit in toolkits:
        if not toolkit:
            continue
        prefix = f"{toolkit.upper()}_"
        if upper.startswith(prefix) and (
            best_prefix is None or len(prefix) > len(best_prefix)
        ):
            best_prefix = prefix
            best_toolkit = toolkit

    if best_prefix and best_toolkit:
        return best_toolkit.lower(), composio_slug[len(best_prefix) :]

    integration, _, action = composio_slug.partition("_")
    return integration.lower(), action or composio_slug


def translate_runtime_search(
    search: ComposioSearchResult,
    *,
    integration: Optional[str] = None,
) -> List[GatewaySearchResult]:
    """Translate a provider search into the ``gateway.search`` result (contracts §7).

    Same splitter as discovery, so one provider slug maps to one Agenta integration and
    tool key everywhere. Two kinds of hit are dropped: one whose slug yields no tool key,
    and one with no object input schema, because the model would have nothing to fill in
    and contracts §7 requires the schema. Nothing here reads permission: the runner
    filters the list against its private policy and caps it.
    """
    wanted = integration.lower() if integration else None

    results: List[GatewaySearchResult] = []
    seen: Set[Tuple[str, str]] = set()
    for result in search.results:
        for slug in list(result.primary_tool_slugs) + list(result.related_tool_slugs):
            integration_key, tool_key = split_composio_slug(slug, result.toolkits)
            if not integration_key or not tool_key:
                continue
            if wanted is not None and integration_key != wanted:
                continue
            if (integration_key, tool_key) in seen:
                continue

            schema = search.tool_schemas.get(slug)
            input_schema = schema.input_schema if schema else None
            if not is_object_schema(input_schema):
                continue

            seen.add((integration_key, tool_key))
            results.append(
                GatewaySearchResult(
                    integration=integration_key,
                    tool=tool_key,
                    name=_display_name(tool_key),
                    description=schema.description if schema else None,
                    input_schema=input_schema,
                )
            )
    return results


_WORD = re.compile(r"[a-z0-9]+")

# Words that every description holds, so they rank nothing.
_STOP_WORDS = frozenset(
    "a an and any as at be by for from i in is it me my of on or the this to use "
    "using via with".split()
)

# Verbs that most tool keys start with. They help order the tools a query matches, but
# a tool that matches only these words does not answer the query.
_VERB_WORDS = frozenset(
    "add create delete fetch find get list read remove retrieve search set show "
    "update".split()
)

# Each result carries its full input schema, so a broad match stays small.
_MAX_RANKED_ENTRIES = 10


def _forms(word: str) -> Set[str]:
    """The word and its singular, so ``stories`` meets ``story``, ``lists`` ``list``,
    ``caches`` ``cache`` and ``fetches`` ``fetch``."""
    if len(word) > 4 and word.endswith("ies"):
        return {word, word[:-3] + "y"}
    if len(word) > 4 and word.endswith(("ches", "shes", "sses", "xes", "zes")):
        return {word, word[:-1], word[:-2]}
    if len(word) > 3 and word.endswith("s") and not word.endswith("ss"):
        return {word, word[:-1]}
    return {word}


def _words(text: Optional[str]) -> Set[str]:
    return {
        form for word in _WORD.findall((text or "").lower()) for form in _forms(word)
    }


def _query_words(query: str, integration: str) -> List[str]:
    """The query words, without the ones that only name the integration.

    "Hacker News" in a query for ``hackernews`` matches every description of that
    catalog, so it ranks nothing.
    """
    words = _WORD.findall(query.lower())
    name = integration.lower().replace("_", "")
    kept: List[str] = []
    start = 0
    while start < len(words):
        size = next(
            (
                size
                for size in (1, 2, 3)
                if "".join(words[start : start + size]) == name
            ),
            0,
        )
        if size:
            start += size
        else:
            kept.append(words[start])
            start += 1
    return list(dict.fromkeys(word for word in kept if word not in _STOP_WORDS))


def rank_catalog_entries(
    query: str,
    integration: str,
    entries: List[ToolCatalogEntry],
) -> List[GatewaySearchResult]:
    """Rank one catalog's tools by the query words they share, best first.

    A query word found in the tool key scores 2, one found only in the description
    scores 1. A tool must match at least one word that is not a verb, so a query that
    shares only ``get`` with a catalog answers nothing. Only tools scoring at least
    half the best score are kept, at most ``_MAX_RANKED_ENTRIES``. Ties keep catalog
    order.
    """
    wanted = [
        (forms, bool(forms & _VERB_WORDS))
        for forms in map(_forms, _query_words(query, integration))
    ]
    scored: List[Tuple[int, GatewaySearchResult]] = []
    for entry in entries:
        if not is_object_schema(entry.input_schema):
            continue
        in_key = _words(entry.key.replace("_", " "))
        in_description = _words(entry.description)
        hits = [
            (2 if forms & in_key else 1 if forms & in_description else 0, is_verb)
            for forms, is_verb in wanted
        ]
        if not any(points and not is_verb for points, is_verb in hits):
            continue
        scored.append(
            (
                sum(points for points, _ in hits),
                GatewaySearchResult(
                    integration=integration,
                    tool=entry.key,
                    name=_display_name(entry.key),
                    description=entry.description,
                    input_schema=entry.input_schema,
                ),
            )
        )
    if not scored:
        return []
    best = max(score for score, _ in scored)
    scored.sort(key=lambda pair: pair[0], reverse=True)
    kept = [result for score, result in scored if 2 * score >= best]
    return kept[:_MAX_RANKED_ENTRIES]


def _display_name(tool_key: str) -> str:
    return tool_key.replace("_", " ").capitalize()


def is_object_schema(schema: Optional[Dict]) -> bool:
    """A schema the model can fill in as the ``arguments`` object, and nothing else.

    ``properties`` alone does not make a schema an object: an array schema can carry
    properties too, and the run route accepts only an object.
    """
    return isinstance(schema, dict) and schema.get("type") == "object"


def map_guidance_text(text: str, toolkits: List[str]) -> str:
    """Rewrite Composio slugs in prose to friendly ``integration.action`` names.

    Only tokens whose prefix matches a known toolkit are rewritten, so unrelated
    all-caps tokens (e.g. ``HTTP``, ``JSON``) are left untouched.
    """
    known = {toolkit.lower() for toolkit in toolkits if toolkit}

    def _replace(match: "re.Match[str]") -> str:
        token = match.group(0)
        integration, action = split_composio_slug(token, toolkits)
        if integration in known and action:
            return f"{integration}.{action}"
        return token

    return _SLUG_TOKEN_RE.sub(_replace, text)


def referenced_integrations(
    search: ComposioSearchResult,
    *,
    limit_alternatives: int,
) -> List[str]:
    """The integrations a translation will surface (primary + capped alternatives).

    Order-stable and deduped. The service computes connection state only for these,
    so ``connections[]`` mirrors exactly what the agent is offered. Only the first
    primary slug is exposed as a capability's ``tool`` (see ``_translate_one``), so
    only that one feeds the referenced set — never the unused extra primaries.
    """
    seen: Set[str] = set()
    out: List[str] = []
    for result in search.results:
        for slug in (
            _primary_slugs(result)[:1]
            + result.related_tool_slugs[: max(limit_alternatives, 0)]
        ):
            integration, _ = split_composio_slug(slug, result.toolkits)
            if integration and integration not in seen:
                seen.add(integration)
                out.append(integration)
    return out


def translate_search_result(
    search: ComposioSearchResult,
    connection_states: Dict[str, ConnectionRequirement],
    *,
    limit_alternatives: int = 3,
    trigger_use_cases: Optional[Set[str]] = None,
) -> CapabilitiesResult:
    """Build the Agenta-native ``CapabilitiesResult`` from a parsed search.

    ``connection_states`` maps an (lowercased) integration to its resolved
    requirement (state + slug + create affordance), computed fresh by the service.
    ``trigger_use_cases`` are the fragments that read like triggers (D5).
    """
    trigger_use_cases = trigger_use_cases or set()
    all_toolkits = _all_toolkits(search)

    capabilities: List[Capability] = []
    for result in search.results:
        capabilities.append(
            _translate_one(
                result,
                search=search,
                connection_states=connection_states,
                limit_alternatives=limit_alternatives,
                is_trigger=result.use_case in trigger_use_cases,
            )
        )

    guidance = _translate_guidance(search, all_toolkits)

    # connections[]: one per referenced integration, in surfaced order.
    connections = [
        connection_states[integration]
        for integration in referenced_integrations(
            search, limit_alternatives=limit_alternatives
        )
        if integration in connection_states
    ]

    # ready means create-and-run now: every requested use_case must resolve to a
    # primary tool whose connection is ready. A use_case with no primary match (no
    # tool/connection) keeps the result not-ready instead of being silently dropped.
    ready = bool(capabilities) and all(
        capability.tool is not None
        and capability.connection is not None
        and capability.connection.state == ToolConnectionState.READY
        for capability in capabilities
    )

    notes: List[str] = []
    if any(capability.note for capability in capabilities):
        notes.append(_TRIGGER_TOP_NOTE)

    return CapabilitiesResult(
        capabilities=capabilities,
        connections=connections,
        guidance=guidance,
        ready=ready,
        notes=notes,
    )


# ---------------------------------------------------------------------------
# Internals
# ---------------------------------------------------------------------------


def _primary_slugs(result: ComposioSearchQueryResult) -> List[str]:
    return list(result.primary_tool_slugs)


def _all_toolkits(search: ComposioSearchResult) -> List[str]:
    toolkits: List[str] = []
    seen: Set[str] = set()
    for result in search.results:
        for toolkit in result.toolkits:
            key = toolkit.lower()
            if key not in seen:
                seen.add(key)
                toolkits.append(toolkit)
    for schema in search.tool_schemas.values():
        if schema.toolkit and schema.toolkit.lower() not in seen:
            seen.add(schema.toolkit.lower())
            toolkits.append(schema.toolkit)
    return toolkits


def _translate_one(
    result: ComposioSearchQueryResult,
    *,
    search: ComposioSearchResult,
    connection_states: Dict[str, ConnectionRequirement],
    limit_alternatives: int,
    is_trigger: bool,
) -> Capability:
    primary_slugs = _primary_slugs(result)
    note = _TRIGGER_CAPABILITY_NOTE if is_trigger else None

    if not primary_slugs:
        return Capability(use_case=result.use_case, note=note)

    primary_slug = primary_slugs[0]
    integration, action = split_composio_slug(primary_slug, result.toolkits)
    schema = search.tool_schemas.get(primary_slug)
    requirement = connection_states.get(integration)

    is_ready = (
        requirement is not None and requirement.state == ToolConnectionState.READY
    )
    tool = DiscoveredTool(
        integration=integration,
        action=action,
        connection=requirement.slug if is_ready else None,
        input_schema=schema.input_schema if schema else None,
        description=schema.description if schema else None,
        provider_action=primary_slug,
    )

    connection = None
    if requirement is not None:
        connection = CapabilityConnection(
            state=requirement.state,
            slug=requirement.slug if is_ready else None,
        )

    alternatives = _translate_alternatives(
        result,
        search=search,
        limit_alternatives=limit_alternatives,
    )

    return Capability(
        use_case=result.use_case,
        integration=integration,
        tool=tool,
        alternatives=alternatives,
        connection=connection,
        difficulty=result.difficulty,
        note=note,
    )


def _translate_alternatives(
    result: ComposioSearchQueryResult,
    *,
    search: ComposioSearchResult,
    limit_alternatives: int,
) -> List[DiscoveredAlternative]:
    alternatives: List[DiscoveredAlternative] = []
    for slug in result.related_tool_slugs[: max(limit_alternatives, 0)]:
        integration, action = split_composio_slug(slug, result.toolkits)
        schema = search.tool_schemas.get(slug)
        alternatives.append(
            DiscoveredAlternative(
                integration=integration,
                action=action,
                description=schema.description if schema else None,
                provider_action=slug,
            )
        )
    return alternatives


def _translate_guidance(
    search: ComposioSearchResult,
    toolkits: List[str],
) -> CapabilityGuidance:
    plan_steps: List[str] = []
    pitfalls: List[str] = []
    for result in search.results:
        plan_steps.extend(result.recommended_plan_steps)
        pitfalls.extend(result.known_pitfalls)

    return CapabilityGuidance(
        plan_steps=_dedupe(map_guidance_text(step, toolkits) for step in plan_steps),
        pitfalls=_dedupe(map_guidance_text(item, toolkits) for item in pitfalls),
    )


def _dedupe(items) -> List[str]:
    seen: Set[str] = set()
    out: List[str] = []
    for item in items:
        if item and item not in seen:
            seen.add(item)
            out.append(item)
    return out
