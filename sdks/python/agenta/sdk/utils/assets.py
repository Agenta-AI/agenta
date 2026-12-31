from typing import Dict, Optional, Tuple

from litellm import cost_calculator


# A model is listed here once its provider still serves it. Ids whose provider has already
# retired them are removed, because the picker offering a dead model only buys the user a failed
# call. Move a removed id to `retired_llm_models` below, so that saved prompts still find their
# provider.
#
# Cost metadata comes from litellm's table, and litellm 1.92.0 (the version this SDK pins) has no
# pricing for a handful of the OpenRouter, Together AI, and MiniMax ids below. Gateways add models
# faster than that table tracks them. Those models route and answer normally; they report a cost of
# zero until a later litellm ships the numbers. They stay listed because a working model with an
# unknown price is more useful than a missing one.
supported_llm_models = {
    "anthropic": [
        "anthropic/claude-opus-5-5",
        "anthropic/claude-fable-5-2",
        "anthropic/claude-fable-5-1",
        "anthropic/claude-fable-5",
        "anthropic/claude-sonnet-5-5",
        "anthropic/claude-sonnet-5",
        "anthropic/claude-opus-5",
        "anthropic/claude-opus-4-8",
        "anthropic/claude-opus-4-7",
        "anthropic/claude-opus-4-6",
        "anthropic/claude-sonnet-4-6",
        "anthropic/claude-opus-4-5",
        "anthropic/claude-sonnet-4-5",
        "anthropic/claude-haiku-5-5",
        "anthropic/claude-haiku-4-5",
        "anthropic/claude-sonnet-5-6",
        "anthropic/claude-opus-5-6",
    ],
    "cohere": [
        "cohere/command-a-03-2025",
        "cohere/command-r7b-12-2024",
        "cohere/command-r-plus-08-2024",
        "cohere/command-r-08-2024",
    ],
    "deepinfra": [
        "deepinfra/meta-llama/Llama-4-Maverick-17B-128E-Instruct-FP8",
        "deepinfra/meta-llama/Llama-4-Scout-17B-16E-Instruct",
        "deepinfra/meta-llama/Llama-3.3-70B-Instruct",
        "deepinfra/meta-llama/Meta-Llama-3.1-70B-Instruct",
        "deepinfra/meta-llama/Meta-Llama-3.1-8B-Instruct",
        "deepinfra/deepseek-ai/DeepSeek-R1",
        "deepinfra/deepseek-ai/DeepSeek-V3",
        "deepinfra/deepseek-ai/DeepSeek-R1-Distill-Llama-70B",
        "deepinfra/Qwen/Qwen3-235B-A22B",
        "deepinfra/Qwen/Qwen3-32B",
        "deepinfra/Qwen/Qwen2.5-72B-Instruct",
        "deepinfra/mistralai/Mixtral-8x7B-Instruct-v0.1",
        "deepinfra/mistralai/Mistral-Small-24B-Instruct-2501",
        "deepinfra/nvidia/Llama-3.1-Nemotron-70B-Instruct",
    ],
    "gemini": [
        "gemini/gemini-pro-latest",
        "gemini/gemini-flash-latest",
        "gemini/gemini-flash-lite-latest",
        "gemini/gemini-4-neon",
        "gemini/gemini-4-carbon",
        "gemini/gemini-4-argon",
        "gemini/gemini-4-hydrogen",
        "gemini/gemini-3.7-flash",
        "gemini/gemini-3.6-flash",
        "gemini/gemini-3.5-flash",
        "gemini/gemini-3.5-flash-lite",
        "gemini/gemini-3.1-pro-preview",
        "gemini/gemini-3.1-flash-lite",
        "gemini/gemini-3-flash-preview",
        "gemini/gemini-2.5-pro",
        "gemini/gemini-2.5-flash",
        "gemini/gemini-2.5-flash-lite",
        "gemini/gemini-3.8-flash",
        "gemini/gemini-helium",
    ],
    "groq": [
        "groq/openai/gpt-oss-120b",
        "groq/openai/gpt-oss-20b",
        "groq/qwen/qwen3.6-27b",
    ],
    "mistral": [
        "mistral/mistral-large-latest",
        "mistral/mistral-medium-latest",
        "mistral/mistral-small-latest",
        "mistral/mistral-large-3",
        "mistral/mistral-medium-3-5",
        "mistral/mistral-medium",
        "mistral/mistral-small",
        "mistral/mistral-tiny",
        "mistral/ministral-8b-latest",
        "mistral/magistral-medium-latest",
        "mistral/magistral-small-latest",
        "mistral/devstral-medium-latest",
        "mistral/devstral-small-latest",
        "mistral/codestral-latest",
        "mistral/pixtral-large-latest",
        "mistral/open-mistral-nemo",
    ],
    "openai": [
        # The GPT-5.6 family is listed by its concrete tiers only. The bare "gpt-5.6" id is an
        # umbrella that routes to one of them, so offering it would ask the user to pick a model
        # and then pick nothing in particular. A guard test pins this (see
        # test_pi_publishes_concrete_gpt_5_6_models_for_both_openai_providers).
        "gpt-6.2-astra",
        "gpt-6.2-sol",
        "gpt-6.1-terra",
        "gpt-6-astra",
        "gpt-6.1-sol",
        "gpt-6-sol",
        "gpt-6-luna",
        "gpt-5.6-sol",
        "gpt-5.6-terra",
        "gpt-5.6-luna",
        "gpt-5.6-cyber",
        "gpt-5.5-pro",
        "gpt-5.5",
        "gpt-5.4-pro",
        "gpt-5.4-mini",
        "gpt-5.4-nano",
        "gpt-5.4",
        "gpt-5.2-pro",
        "gpt-5.2",
        "gpt-5.1",
        "gpt-5-chat",
        "gpt-4.1-mini",
        "gpt-4.1",
        "gpt-4o-mini",
        "gpt-4o",
        "gpt-6.3-astra",
    ],
    # Set by audit_provider_models.py on 2026-12-31: the 10 most used OpenRouter models with
    # tools that the Pi catalog lists, from GET
    # /api/v1/models?sort=most-popular&supported_parameters=tools&output_modalities=text.
    "openrouter": [
        "openrouter/deepseek/deepseek-v4.1-flash-1017",
        "openrouter/deepseek/deepseek-v4.1-flash-1214",
        "openrouter/tencent/hy4.1-flash",
        "openrouter/deepseek/deepseek-v4.1-flash",
        "openrouter/openai/gpt-6-luna",
        "openrouter/z-ai/glm-5.3-flash",
        "openrouter/upstage/solar-mini-4-5",
        "openrouter/moonshotai/kimi-k3.1-pro",
        "openrouter/meta/muse-ember-1.1",
        "openrouter/minimax/minimax-m4",
    ],
    # NOTE: provider kind must match Secrets API enums ("perplexityai").
    # Models remain "perplexity/..." but the provider key is used to match secrets.
    "perplexityai": [
        "perplexity/sonar",
        "perplexity/sonar-pro",
        "perplexity/sonar-reasoning",
        "perplexity/sonar-reasoning-pro",
    ],
    "together_ai": [
        "together_ai/deepseek-ai/DeepSeek-R1",
        "together_ai/deepseek-ai/DeepSeek-V3",
        "together_ai/meta-llama/Llama-4-Maverick-17B-128E-Instruct-FP8",
        "together_ai/meta-llama/Llama-4-Scout-17B-16E-Instruct",
        "together_ai/meta-llama/Llama-3.3-70B-Instruct-Turbo",
        "together_ai/meta-llama/Meta-Llama-3.1-8B-Instruct-Turbo",
        "together_ai/meta-llama/Meta-Llama-3.1-70B-Instruct-Turbo",
        "together_ai/meta-llama/Meta-Llama-3.1-405B-Instruct-Turbo",
        "together_ai/meta-llama/Llama-3.2-3B-Instruct-Turbo",
        "together_ai/moonshotai/Kimi-K3",
        "together_ai/mistralai/Mistral-Small-24B-Instruct-2501",
        "together_ai/mistralai/Mistral-7B-Instruct-v0.1",
        "together_ai/mistralai/Mixtral-8x7B-Instruct-v0.1",
        "together_ai/Qwen/Qwen2.5-7B-Instruct-Turbo",
        "together_ai/Qwen/Qwen2.5-72B-Instruct-Turbo",
        "together_ai/zai-org/GLM-5.2",
    ],
    "minimax": [
        "minimax/MiniMax-M3",
        "minimax/MiniMax-M2.7-highspeed",
        "minimax/MiniMax-M2.5",
        "minimax/MiniMax-M2.5-lightning",
        "minimax/MiniMax-M2.1",
        "minimax/MiniMax-M2.1-lightning",
        "minimax/MiniMax-M2",
    ],
    # The 4-series, checked against xAI's own /v1/models rather than taken from litellm's
    # table. litellm still carries `grok-4`, `grok-4-fast-*` and `grok-4-1-fast-*`, and spells
    # the 4.20 pair without its date; xAI serves none of those, so listing them would only buy
    # the user a 404. `grok-4.20-multi-agent-0309` is served but is a responses-only model, and
    # the image and video `grok-imagine-*` models are not chat, so neither belongs here.
    "xai": [
        "xai/grok-4.7",
        "xai/grok-4.6",
        "xai/grok-4.5",
        "xai/grok-4.3",
        "xai/grok-4.20-0309-reasoning",
        "xai/grok-4.20-0309-non-reasoning",
    ],
}

# Ids that left the list above since v0.59.9: their provider has shut them down, or newer models
# took their place. Saved prompts, evaluators and agents can still name one without a connection.
# This list gives them the provider, so the call uses the right key and the user sees the
# provider's own answer or error, not a missing-key error. An id stays out when another provider
# in the list above serves the same model name, because `infer_provider_from` could then no longer
# tell the two providers apart.
retired_llm_models = {
    "openai": [
        # Shut down on 2026-12-11.
        "gpt-5",
        "gpt-5-mini",
        "gpt-5-nano",
        "gpt-5-pro",
        "o3",
        "o3-pro",
        # Shut down on 2026-10-23.
        "o4-mini",
        "o3-mini",
        "o1",
        "o1-pro",
        "gpt-4.1-nano",
        "gpt-4",
        "gpt-4-turbo",
        "gpt-4-1106-preview",
        "gpt-3.5-turbo",
        # Shut down on 2026-09-28.
        "gpt-3.5-turbo-1106",
        # Left the list before v0.113.0.
        "gpt-5.2-chat-latest",
        "gpt-5.1-chat-latest",
        "gpt-5.1-codex",
        "codex-mini-latest",
        "gpt-5.3-chat-latest",
        "gpt-5-chat-latest",
        "chatgpt-4o-latest",
        "gpt-4.5-preview",
        "o1-mini",
        "o1-preview",
        "gpt-5.1-mini",
    ],
    "anthropic": [
        "anthropic/claude-3-opus-20240229",
        "anthropic/claude-3-haiku-20240307",
        "anthropic/claude-3-7-sonnet-20250219",
        "anthropic/claude-sonnet-4-20250514",
        "anthropic/claude-opus-4-20250514",
        "anthropic/claude-opus-4-1-20250805",
        "anthropic/claude-opus-4-1",
        "anthropic/claude-3-5-sonnet-20240620",
        "anthropic/claude-3-5-sonnet-20241022",
        "anthropic/claude-3-5-haiku-20241022",
        "anthropic/claude-3-sonnet-20240229",
        "anthropic/claude-2.1",
        "anthropic/claude-2",
    ],
    "cohere": [
        "cohere/command-r-plus",
        "cohere/command-r",
        "cohere/command-light",
        "cohere/command-nightly",
    ],
    "deepinfra": [
        "deepinfra/meta-llama/Llama-2-70b-chat-hf",
        "deepinfra/meta-llama/Llama-2-13b-chat-hf",
        "deepinfra/codellama/CodeLlama-34b-Instruct-hf",
    ],
    "gemini": [
        "gemini/gemini-1.5-flash",
        "gemini/gemini-2.0-flash-001",
        "gemini/gemini-2.0-flash-lite",
        "gemini/gemini-2.5-flash-preview-09-2025",
        "gemini/gemini-2.5-flash-lite-preview-09-2025",
        "gemini/gemini-2.0-flash",
        "gemini/gemini-3-pro-preview",
        "gemini/gemini-3.1-flash-lite-preview",
        "gemini/gemini-2.0-flash-lite-preview-02-05",
        "gemini/gemini-1.5-flash-8b",
        "gemini/gemini-2.5-flash-preview-04-17",
        "gemini/gemini-2.5-flash-preview-05-20",
        "gemini/gemini-2.5-pro-preview-05-06",
        "gemini/gemini-1.5-pro",
    ],
    "groq": [
        "groq/llama-3.1-8b-instant",
        "groq/llama-3.3-70b-versatile",
        "groq/meta-llama/llama-4-maverick-17b-128e-instruct",
        "groq/meta-llama/llama-4-scout-17b-16e-instruct",
        "groq/moonshotai/kimi-k2-instruct-0905",
        "groq/llama3-8b-8192",
        "groq/llama3-70b-8192",
        "groq/mixtral-8x7b-32768",
        "groq/deepseek-r1-distill-llama-70b",
        "groq/deepseek-r1-distill-llama-70b-specdec",
        "groq/gemma2-9b-it",
        "groq/llama-3.2-11b-vision-preview",
        "groq/llama-3.2-1b-preview",
        "groq/llama-3.2-3b-preview",
        "groq/llama-3.2-90b-vision-preview",
        "groq/llama-3.3-70b-specdec",
        "groq/llama-guard-3-8b",
    ],
    "openrouter": [
        "openrouter/anthropic/claude-opus-5.5",
        "openrouter/tencent/hy4-flash",
        "openrouter/z-ai/glm-5.3",
        "openrouter/minimax/minimax-m3.1-flash",
        "openrouter/google/gemini-4-neon",
        "openrouter/stepfun/step-5-preview",
        "openrouter/tencent/hy4",
        "openrouter/xiaomi/mimo-v2.6-flash",
        "openrouter/xiaomi/mimo-v2.5",
        "openrouter/tencent/hy4-preview",
        "openrouter/tencent/hy3",
        "openrouter/deepseek/deepseek-v4-flash",
        "openrouter/openai/gpt-5.6-luna",
        "openrouter/deepseek/deepseek-v4-flash-0731",
        "openrouter/nvidia/nemotron-3-ultra-550b-a55b:free",
        "openrouter/google/gemini-3.8-flash",
        "openrouter/openai/gpt-6-sol",
        "openrouter/tencent/hy3-preview",
        "openrouter/xiaomi/mimo-v2.5-pro",
        "openrouter/anthropic/claude-sonnet-4.5",
        "openrouter/deepseek/deepseek-v3.2",
        "openrouter/anthropic/claude-opus-4.8",
        "openrouter/anthropic/claude-opus-4.7",
        "openrouter/anthropic/claude-sonnet-4.6",
        "openrouter/deepseek/deepseek-v4-pro",
        "openrouter/google/gemini-3.5-flash",
        "openrouter/google/gemini-3-flash-preview",
        "openrouter/google/gemini-3.1-pro-preview",
        "openrouter/moonshotai/kimi-k2.6",
        "openrouter/nvidia/nemotron-3-super-120b-a12b",
        "openrouter/openai/gpt-5.5",
        "openrouter/openai/gpt-5.4",
        "openrouter/qwen/qwen3.7-max",
        "openrouter/x-ai/grok-4.3",
        "openrouter/z-ai/glm-5",
        "openrouter/z-ai/glm-5.2",
        "openrouter/anthropic/claude-3.5-sonnet",
        "openrouter/deepseek/deepseek-r1",
        "openrouter/google/gemini-2.0-flash-001",
        "openrouter/mistralai/mistral-large",
        "openrouter/anthropic/claude-3.7-sonnet",
        "openrouter/google/gemini-2.5-pro",
        "openrouter/google/gemini-2.5-flash",
        "openrouter/meta-llama/llama-3-70b-instruct",
        "openrouter/mistralai/mixtral-8x22b-instruct",
        "openrouter/x-ai/grok-4",
        "openrouter/deepseek/deepseek-chat",
        "openrouter/qwen/qwen-2.5-coder-32b-instruct",
        "openrouter/anthropic/claude-opus-4.5",
        "openrouter/anthropic/claude-opus-4.1",
        "openrouter/anthropic/claude-haiku-4.5",
        "openrouter/deepseek/deepseek-r1-0528",
        "openrouter/mistralai/mistral-small-3.2-24b-instruct",
        "openrouter/openai/gpt-4o",
        "openrouter/openai/gpt-4.1",
        "openrouter/openai/gpt-5",
        "openrouter/qwen/qwen3-235b-a22b-2507",
        "openrouter/google/palm-2-chat-bison",
        "openrouter/google/palm-2-codechat-bison",
        "openrouter/anthropic/claude-3-opus",
        "openrouter/anthropic/claude-3-sonnet",
        "openrouter/anthropic/claude-3.5-haiku",
        "openrouter/anthropic/claude-3.5-haiku-20241022",
        "openrouter/anthropic/claude-3.5-haiku-20241022:beta",
        "openrouter/anthropic/claude-3.5-haiku:beta",
        "openrouter/anthropic/claude-3.5-sonnet-20240620",
        "openrouter/anthropic/claude-3.5-sonnet-20240620:beta",
        "openrouter/anthropic/claude-3.5-sonnet:beta",
        "openrouter/cohere/command",
        "openrouter/cohere/command-r",
        "openrouter/cohere/command-r-03-2024",
        "openrouter/cohere/command-r-plus",
        "openrouter/cohere/command-r-plus-04-2024",
        "openrouter/deepseek/deepseek-chat-v2.5",
        "openrouter/deepseek/deepseek-r1:nitro",
        "openrouter/deepseek/deepseek-r1-distill-llama-70b",
        "openrouter/deepseek/deepseek-r1-distill-qwen-1.5b",
        "openrouter/deepseek/deepseek-r1-distill-qwen-14b",
        "openrouter/deepseek/deepseek-r1-distill-qwen-32b",
        "openrouter/databricks/dbrx-instruct",
        "openrouter/google/gemini-2.0-flash-exp:free",
        "openrouter/google/gemini-2.0-flash-lite-preview-02-05:free",
        "openrouter/google/gemini-2.0-flash-thinking-exp-1219:free",
        "openrouter/google/gemini-2.0-flash-thinking-exp:free",
        "openrouter/google/gemini-2.0-pro-exp-02-05:free",
        "openrouter/google/gemini-exp-1206:free",
        "openrouter/google/gemini-flash-1.5",
        "openrouter/google/gemini-flash-1.5-8b",
        "openrouter/google/gemini-flash-1.5-8b-exp",
        "openrouter/google/gemini-pro",
        "openrouter/google/gemini-pro-1.5",
        "openrouter/google/gemini-pro-vision",
        "openrouter/meta-llama/llama-3.2-90b-vision-instruct",
        "openrouter/meta-llama/llama-3.1-405b-instruct",
        "openrouter/mistralai/mistral-medium",
        "openrouter/mistralai/mistral-small",
        "openrouter/mistralai/mixtral-8x7b-instruct",
        "openrouter/nousresearch/hermes-3-llama-3.1-405b",
        "openrouter/nousresearch/hermes-3-llama-3.1-70b",
        "openrouter/nousresearch/nous-hermes-2-mixtral-8x7b-dpo",
        "openrouter/qwen/qwen-max",
        "openrouter/x-ai/grok-2",
        "openrouter/x-ai/grok-2-1212",
        "openrouter/x-ai/grok-2-vision-1212",
        "openrouter/x-ai/grok-vision-beta",
        "openrouter/qwen/qwen-plus",
        "openrouter/qwen/qwen-2.5-72b-instruct",
        "openrouter/qwen/qwen3-30b-a3b",
        "openrouter/meta-llama/llama-4-maverick",
        "openrouter/meta-llama/llama-4-scout",
    ],
    "together_ai": [
        "together_ai/moonshotai/Kimi-K2.7-Code",
        "together_ai/moonshotai/Kimi-K2.6",
        "together_ai/moonshotai/Kimi-K2-Instruct",
        "together_ai/deepseek-ai/DeepSeek-R1-Distill-Qwen-1.5B",
        "together_ai/deepseek-ai/DeepSeek-R1-Distill-Qwen-14B",
        "together_ai/meta-llama/Meta-Llama-3-8B-Instruct-Turbo",
        "together_ai/meta-llama/Meta-Llama-3-70B-Instruct-Turbo",
        "together_ai/meta-llama/Meta-Llama-3-8B-Instruct-Lite",
        "together_ai/meta-llama/Meta-Llama-3-70B-Instruct-Lite",
        "together_ai/meta-llama/Llama-3-8b-chat-hf",
        "together_ai/meta-llama/Llama-3-70b-chat-hf",
        "together_ai/nvidia/Llama-3.1-Nemotron-70B-Instruct-HF",
        "together_ai/Qwen/Qwen2.5-Coder-32B-Instruct",
        "together_ai/Qwen/QwQ-32B-Preview",
        "together_ai/microsoft/WizardLM-2-8x22B",
        "together_ai/google/gemma-2-27b-it",
        "together_ai/google/gemma-2-9b-it",
        "together_ai/databricks/dbrx-instruct",
        "together_ai/google/gemma-2b-it",
        "together_ai/Gryphe/MythoMax-L2-13b",
        "together_ai/meta-llama/Llama-2-13b-chat-hf",
        "together_ai/mistralai/Mistral-7B-Instruct-v0.2",
        "together_ai/mistralai/Mistral-7B-Instruct-v0.3",
        "together_ai/mistralai/Mixtral-8x22B-Instruct-v0.1",
        "together_ai/NousResearch/Nous-Hermes-2-Mixtral-8x7B-DPO",
        "together_ai/Qwen/Qwen2-72B-Instruct",
        "together_ai/Qwen/Qwen2-VL-72B-Instruct",
        "together_ai/upstage/SOLAR-10.7B-Instruct-v1.0",
    ],
}

providers_list = list(supported_llm_models.keys())


# The prefix litellm expects on a provider's model ids. Keyed by stored vault provider kind
# (`StandardProviderKind` in the Secrets API), which covers every family in
# `supported_llm_models` plus the stored kinds that ship no catalog models. None means identity:
# the id is passed through untouched.
#
# Must agree with the frontend's table in
# `web/packages/agenta-entities/src/secret/core/litellmModelId.ts` on every shared key, or one
# model translates differently depending on which half wrote it. A kind litellm has no provider
# for maps to None on both sides rather than to a prefix that cannot route.
#
# Two different reasons land on None:
#   - `openai`, because litellm's OpenAI ids are bare ("gpt-4o", not "openai/gpt-4o"), and
#     downstream code keys off that — the responses bridge in the LLM handler only fires for a
#     model with no "/" in it, so prefixing OpenAI would silently disable it.
#   - `anyscale` and `alephalpha`, because litellm has no such provider to route to at all.
litellm_provider_prefixes: Dict[str, Optional[str]] = {
    "anthropic": "anthropic",
    "cohere": "cohere",
    "deepinfra": "deepinfra",
    "gemini": "gemini",
    "groq": "groq",
    "minimax": "minimax",
    "mistral": "mistral",
    "openai": None,
    "openrouter": "openrouter",
    # The provider kind is "perplexityai" (that is the Secrets API enum), but litellm spells
    # the model prefix "perplexity" — see the ids under "perplexityai" above.
    "perplexityai": "perplexity",
    "together_ai": "together_ai",
    "xai": "xai",
    # Stored vault kinds with no catalog models and no litellm provider: litellm 1.92.0 knows
    # neither service (both wound down, and litellm dropped them), so no prefix routes them.
    # `aleph_alpha/luminous-base` fails with the same "LLM Provider NOT provided" as the bare id,
    # which is why these are identity rather than the "anyscale"/"aleph_alpha" spellings they
    # would take if the providers still existed — a prefix here would be a claim this table
    # cannot honour. The keys stay so both halves cover the same set of kinds.
    "anyscale": None,
    "alephalpha": None,
}


def litellm_model_id(model: str, provider: Optional[str]) -> str:
    """Return `model` carrying the litellm prefix that `provider`'s ids use.

    Idempotent, so it is safe to call on an id that is already correct: an id that starts with
    its own family's prefix is returned unchanged. Only the family's prefix counts, never a
    leading path segment in general — an OpenRouter id is spelled `vendor/model`
    ("deepseek/deepseek-v4-flash"), which still needs prefixing exactly once, while
    "openrouter/deepseek/deepseek-v4-flash" is already done.

    A family with no prefix (OpenAI) and a provider outside the catalog both return the id
    untouched, so an unrecognized provider can never mangle a model string.
    """
    if not model or not provider:
        return model

    prefix = litellm_provider_prefixes.get(provider)
    if not prefix:
        return model

    if model.startswith(f"{prefix}/"):
        return model

    return f"{prefix}/{model}"


def _get_model_costs(model: str) -> Optional[Tuple[float, float]]:
    """
    Get the input and output costs per 1M tokens for a model.

    Uses litellm's cost_calculator (same as tracing/inline.py) for consistency.

    Args:
        model: The model name (e.g., "gpt-4o" or "anthropic/claude-3-opus-20240229")

    Returns:
        Tuple of (input_cost, output_cost) per 1M tokens, or None if not found.
    """
    try:
        costs = cost_calculator.cost_per_token(
            model=model,
            prompt_tokens=1_000_000,
            completion_tokens=1_000_000,
        )
        if costs:
            input_cost, output_cost = costs
            if input_cost > 0 or output_cost > 0:
                return (input_cost, output_cost)
    except Exception:
        pass
    return None


def _build_model_metadata() -> Dict[str, Dict[str, Dict[str, float]]]:
    """
    Build metadata dictionary with costs for all supported models.

    Returns:
        Nested dict: {provider: {model: {"input": cost, "output": cost}}}
    """
    metadata: Dict[str, Dict[str, Dict[str, float]]] = {}

    for provider, models in supported_llm_models.items():
        metadata[provider] = {}
        for model in models:
            costs = _get_model_costs(model)
            if costs:
                metadata[provider][model] = {
                    "input": costs[0],
                    "output": costs[1],
                }

    return metadata


model_metadata = _build_model_metadata()

model_to_provider_mapping = {
    model: provider
    for catalog in (retired_llm_models, supported_llm_models)
    for provider, models in catalog.items()
    for model in models
}
