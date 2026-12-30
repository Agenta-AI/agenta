import re
from functools import lru_cache
from types import ModuleType
from typing import Dict, Iterator, Optional, Tuple

from agenta.sdk.agents.model_catalog import (
    ModelCatalogEntry,
    ModelPricing,
    claude_model_catalog,
    codex_model_catalog,
    pi_model_catalog,
)

from oss.src.utils.logging import get_module_logger

log = get_module_logger(__name__)


# Bare family names that harnesses send as the model id (e.g. Claude Code's "sonnet"), mapped
# to the model each one runs in the pinned Claude Code build.
MODEL_ALIASES: Dict[str, str] = {
    entry.id: entry.resolved_id
    for entry in claude_model_catalog().models
    if entry.resolved_id
}


@lru_cache(maxsize=1)
def _litellm() -> ModuleType:
    """litellm, imported and given the catalog prices on first use.

    Importing litellm downloads its model price table, so this module defers it until a span
    is actually priced instead of paying for it whenever the tracing code is imported.
    """
    import litellm  # pylint: disable=import-outside-toplevel

    _register_catalog_prices(litellm)

    return litellm


@lru_cache(maxsize=1)
def _pricing_provider_prefixes() -> frozenset[str]:
    """Provider prefixes litellm knows, plus OpenRouter.

    Only a prefix litellm knows as a provider is stripped. `my-gateway/gpt-4o` is a custom
    deployment with its own prices, so it must not fall through to the public `gpt-4o` price.
    """
    import litellm  # pylint: disable=import-outside-toplevel

    return frozenset(
        str(getattr(provider, "value", provider)).lower()
        for provider in litellm.provider_list
    ) | {"openrouter"}


# litellm keys these providers' models by the bare model id, and every other provider's
# models with the provider prefix.
_BARE_KEY_PROVIDERS = frozenset({"openai", "anthropic"})


def _catalog_price_key(entry: ModelCatalogEntry) -> Optional[str]:
    """The litellm price-map key for a catalog model, or None for a provider litellm lacks."""
    if entry.provider not in _pricing_provider_prefixes():
        return None

    model = entry.resolved_id or entry.id
    prefix, separator, rest = model.partition("/")
    if separator and prefix == entry.provider and prefix in _BARE_KEY_PROVIDERS:
        return rest

    return model


def _catalog_price_entry(provider: str, pricing: ModelPricing) -> dict:
    per_token = 1_000_000
    price = {
        "litellm_provider": provider,
        "mode": "chat",
        "input_cost_per_token": pricing.input_per_mtok / per_token,
        "output_cost_per_token": pricing.output_per_mtok / per_token,
    }
    if pricing.cache_read_per_mtok is not None:
        price["cache_read_input_token_cost"] = pricing.cache_read_per_mtok / per_token
    if pricing.cache_write_per_mtok is not None:
        price["cache_creation_input_token_cost"] = (
            pricing.cache_write_per_mtok / per_token
        )
    if provider == "anthropic":
        # Anthropic bills a 1-hour cache write at twice the input price.
        price["cache_creation_input_token_cost_above_1hr"] = (
            2 * pricing.input_per_mtok / per_token
        )

    return price


def _register_catalog_prices(litellm: ModuleType) -> None:
    """Price the agent catalog's models that litellm's price map lacks, from the catalog."""
    additions = {}
    for catalog in (pi_model_catalog(), claude_model_catalog(), codex_model_catalog()):
        for entry in catalog.models:
            key = _catalog_price_key(entry)
            # Router models (`openrouter/auto`) are listed at 0 because their price depends on
            # the model they pick; a 0 price would show a wrong cost instead of none.
            if (
                entry.pricing is None
                or (
                    entry.pricing.input_per_mtok == 0
                    and entry.pricing.output_per_mtok == 0
                )
                or key is None
                or key in litellm.model_cost
                or key in additions
            ):
                continue
            additions[key] = _catalog_price_entry(entry.provider, entry.pricing)

    if not additions:
        return

    # A failed registration leaves these models unpriced; it must not stop pricing.
    try:
        litellm.register_model(additions, persist_across_reloads=False)
    except Exception:  # pylint: disable=broad-exception-caught
        log.warn(
            "Failed to add models to the litellm price map", models=list(additions)
        )


_CONTEXT_HINT = re.compile(r"\[[^\]]*\]$")
_DATE_SUFFIX = re.compile(r"-(?:\d{8}|\d{4}-\d{2}-\d{2})$")
_DOTTED_VERSION = re.compile(r"(?<=\d)\.(?=\d)")


def _has_token_price(key: str) -> bool:
    entry = _litellm().model_cost.get(key)

    return isinstance(entry, dict) and (
        "input_cost_per_token" in entry or "output_cost_per_token" in entry
    )


def _candidates(model: str) -> Iterator[str]:
    yield model

    name = _CONTEXT_HINT.sub("", model.strip()).lower()
    prefix, separator, rest = name.partition("/")
    bases = (
        [name, rest] if separator and prefix in _pricing_provider_prefixes() else [name]
    )

    for base in bases:
        dashed = _DOTTED_VERSION.sub("-", base)
        for candidate in (
            base,
            dashed,
            _DATE_SUFFIX.sub("", base),
            _DATE_SUFFIX.sub("", dashed),
        ):
            yield candidate
            if candidate in MODEL_ALIASES:
                yield MODEL_ALIASES[candidate]

    if prefix != "openrouter":
        yield f"openrouter/{name}"


@lru_cache(maxsize=4096)
def resolve_pricing_model(model: str) -> Optional[str]:
    """Map a reported model name to a litellm price-map key, or None when none applies."""
    for candidate in _candidates(model):
        if _has_token_price(candidate):
            return candidate

    log.warn("No litellm price for model; its spans get no cost", model=model)

    return None


def price_tokens(
    *,
    model: str,
    prompt_tokens: int,
    completion_tokens: int,
    cache_read_tokens: int = 0,
    cache_write_tokens: int = 0,
    one_hour_cache_writes: bool = False,
) -> Tuple[float, float]:
    """(prompt cost, completion cost) in USD, with litellm's inclusive prompt count.

    Cache writes are priced at litellm's 5-minute rate unless `one_hour_cache_writes`
    says they used Anthropic's 1-hour TTL, which bills higher.
    """
    litellm = _litellm()

    if one_hour_cache_writes and cache_write_tokens:
        # pylint: disable-next=import-outside-toplevel
        from litellm.types.utils import (
            CacheCreationTokenDetails,
            PromptTokensDetailsWrapper,
            Usage,
        )

        # litellm prices the 1-hour rate only from a usage object's TTL split.
        usage = Usage(
            prompt_tokens=prompt_tokens,
            completion_tokens=completion_tokens,
            total_tokens=prompt_tokens + completion_tokens,
            prompt_tokens_details=PromptTokensDetailsWrapper(
                cached_tokens=cache_read_tokens,
                cache_creation_tokens=cache_write_tokens,
                cache_creation_token_details=CacheCreationTokenDetails(
                    ephemeral_1h_input_tokens=cache_write_tokens,
                    ephemeral_5m_input_tokens=0,
                ),
            ),
        )
        return litellm.cost_calculator.cost_per_token(model=model, usage_object=usage)

    # Cache kwargs only when non-zero, so an uncached span keeps the legacy call shape.
    cache_kwargs = {}
    if cache_read_tokens:
        cache_kwargs["cache_read_input_tokens"] = cache_read_tokens
    if cache_write_tokens:
        cache_kwargs["cache_creation_input_tokens"] = cache_write_tokens

    return litellm.cost_calculator.cost_per_token(
        model=model,
        prompt_tokens=prompt_tokens,
        completion_tokens=completion_tokens,
        **cache_kwargs,
    )
