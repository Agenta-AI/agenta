# /// script
# requires-python = ">=3.11"
# dependencies = ["httpx>=0.27"]
# ///
"""Count Gemini stalls on the native route and on the OpenAI-compatible route.

A stall is a streamed follow-up call that sends no first byte within the limit (90 seconds by
default). Each follow-up carries one conversation with two tool calls that hold thought
signatures, and their results: the shape that stalled on Google's OpenAI-compatible stream
(`docs/design/gemini-native-door`).

Targets, chosen by the environment:

- Google directly: set `GEMINI_API_KEY`.
- The Agenta gateway with the project's Gemini key: set `AGENTA_API_URL` (for example
  `https://cloud.agenta.ai/api`) and `AGENTA_API_KEY`. The calls go to
  `/gateways/llms/standard/gemini/v1beta` and `/gateways/llms/standard/gemini/v1`.

Optional: `GEMINI_MODEL` (default `gemini-3.8-flash`), `STALL_CALLS` per route (default 120),
`STALL_SECONDS` (default 90), `STALL_CONCURRENCY` (default 10), `STALL_ROUTES`
(`native,chat`, the default, or one of them).

    uv run api/oss/tests/manual/gateways/gemini_native_stall_check.py
"""

import asyncio
import contextlib
import json
import os
import statistics
import sys
import time
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple

import httpx

GOOGLE = "https://generativelanguage.googleapis.com/v1beta"
MODEL = os.environ.get("GEMINI_MODEL", "gemini-3.8-flash")
CALLS = int(os.environ.get("STALL_CALLS", "120"))
LIMIT = float(os.environ.get("STALL_SECONDS", "90"))
CONCURRENCY = int(os.environ.get("STALL_CONCURRENCY", "10"))
ROUTES = os.environ.get("STALL_ROUTES", "native,chat").split(",")

PROMPT = (
    "Get the weather in Paris and in Tokyo. Call get_weather once for each city, both in "
    "this turn, then compare them in one sentence."
)
WEATHER = {"Paris": "12 C, rain", "Tokyo": "21 C, clear"}
SYSTEM = "You are a terse assistant. Use the tools you are given."


@dataclass
class Target:
    native_base: str
    native_headers: Dict[str, str]
    chat_base: str
    chat_headers: Dict[str, str]
    label: str


def target() -> Target:
    api_url = os.environ.get("AGENTA_API_URL", "").rstrip("/")
    if api_url:
        api_key = os.environ.get("AGENTA_API_KEY", "")
        if not api_key:
            sys.exit("AGENTA_API_URL is set; AGENTA_API_KEY is required too.")
        credential = api_key if api_key.startswith("ApiKey ") else f"ApiKey {api_key}"
        route = f"{api_url}/gateways/llms/standard/gemini"
        return Target(
            native_base=f"{route}/v1beta",
            # Google's SDK always sends a key; the gateway drops it and uses the vault's.
            native_headers={
                "X-AG-Credentials": credential,
                "x-goog-api-key": "agenta-gateway",
            },
            chat_base=f"{route}/v1",
            chat_headers={"X-AG-Credentials": credential},
            label=f"gateway {api_url}",
        )
    key = os.environ.get("GEMINI_API_KEY", "")
    if not key:
        sys.exit("Set GEMINI_API_KEY, or AGENTA_API_URL and AGENTA_API_KEY.")
    return Target(
        native_base=GOOGLE,
        native_headers={"x-goog-api-key": key},
        chat_base=f"{GOOGLE}/openai",
        chat_headers={"Authorization": f"Bearer {key}"},
        label="Google directly",
    )


# --- the conversations ----------------------------------------------------------- #

NATIVE_TOOLS = [
    {
        "functionDeclarations": [
            {
                "name": "get_weather",
                "description": "The current weather in a city.",
                "parametersJsonSchema": {
                    "type": "object",
                    "properties": {"city": {"type": "string"}},
                    "required": ["city"],
                },
            }
        ]
    }
]
CHAT_TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "get_weather",
            "description": "The current weather in a city.",
            "parameters": {
                "type": "object",
                "properties": {"city": {"type": "string"}},
                "required": ["city"],
            },
        },
    }
]


def _sse_events(raw: str) -> List[Dict[str, Any]]:
    events = []
    for line in raw.splitlines():
        if line.startswith("data:"):
            data = line[5:].strip()
            if data and data != "[DONE]":
                events.append(json.loads(data))
    return events


async def native_conversation(client: httpx.AsyncClient, t: Target) -> Dict[str, Any]:
    """The follow-up request: the prompt, the model's two signed tool calls, their results."""
    first = {
        "contents": [{"role": "user", "parts": [{"text": PROMPT}]}],
        "systemInstruction": {"parts": [{"text": SYSTEM}]},
        "tools": NATIVE_TOOLS,
    }
    url = f"{t.native_base}/models/{MODEL}:streamGenerateContent?alt=sse"
    response = await client.post(url, headers=t.native_headers, json=first, timeout=180)
    if response.status_code != 200:
        sys.exit(f"native setup call failed: HTTP {response.status_code}")
    parts = [
        part
        for event in _sse_events(response.text)
        for candidate in event.get("candidates", [])
        for part in candidate.get("content", {}).get("parts", [])
    ]
    calls = [part for part in parts if "functionCall" in part]
    if len(calls) != 2 or not any("thoughtSignature" in part for part in calls):
        sys.exit(
            f"native setup call returned {len(calls)} tool calls "
            f"(signed: {sum('thoughtSignature' in part for part in calls)}); run it again"
        )
    results = [
        {
            "functionResponse": {
                "name": "get_weather",
                **(
                    {"id": call["functionCall"]["id"]}
                    if "id" in call["functionCall"]
                    else {}
                ),
                "response": {
                    "output": WEATHER.get(call["functionCall"]["args"].get("city"), "?")
                },
            }
        }
        for call in calls
    ]
    return {
        **first,
        "contents": first["contents"]
        + [{"role": "model", "parts": parts}, {"role": "user", "parts": results}],
    }


async def chat_conversation(client: httpx.AsyncClient, t: Target) -> Dict[str, Any]:
    """The same follow-up on the OpenAI-compatible route; the signatures ride the tool calls."""
    messages: List[Dict[str, Any]] = [
        {"role": "system", "content": SYSTEM},
        {"role": "user", "content": PROMPT},
    ]
    first = {"model": MODEL, "messages": messages, "tools": CHAT_TOOLS}
    response = await client.post(
        f"{t.chat_base}/chat/completions",
        headers=t.chat_headers,
        json=first,
        timeout=180,
    )
    if response.status_code != 200:
        sys.exit(f"chat setup call failed: HTTP {response.status_code}")
    message = response.json()["choices"][0]["message"]
    calls = message.get("tool_calls") or []
    signed = sum(
        1
        for call in calls
        if (call.get("extra_content") or {}).get("google", {}).get("thought_signature")
        or "__thought__" in call.get("id", "")
    )
    if len(calls) != 2 or not signed:
        sys.exit(
            f"chat setup call returned {len(calls)} tool calls (signed: {signed}); "
            "run it again"
        )
    results = [
        {
            "role": "tool",
            "tool_call_id": call["id"],
            "content": WEATHER.get(
                json.loads(call["function"]["arguments"]).get("city"), "?"
            ),
        }
        for call in calls
    ]
    return {
        "model": MODEL,
        "messages": messages + [message] + results,
        "tools": CHAT_TOOLS,
        "stream": True,
    }


# --- the follow-ups -------------------------------------------------------------- #


@dataclass
class Tally:
    first_bytes: List[float] = field(default_factory=list)
    stalls: int = 0
    errors: Dict[str, int] = field(default_factory=dict)

    def error(self, kind: str) -> None:
        self.errors[kind] = self.errors.get(kind, 0) + 1


async def follow_up(
    client: httpx.AsyncClient, url: str, headers: Dict[str, str], body: Dict[str, Any]
) -> Tuple[str, Optional[float]]:
    """("ok", seconds to the first byte), ("stall", None) or ("HTTP 429", None)."""
    started = time.monotonic()
    try:
        async with contextlib.AsyncExitStack() as stack:
            try:
                async with asyncio.timeout(LIMIT):
                    response = await stack.enter_async_context(
                        client.stream("POST", url, headers=headers, json=body)
                    )
                    if response.status_code != 200:
                        await response.aread()
                        return f"HTTP {response.status_code}", None
                    stream = response.aiter_bytes()
                    received = [await anext(stream)]
            except TimeoutError:
                return "stall", None
            elapsed = time.monotonic() - started
            # The rest of the stream is read to its end, as a client would. A stream that
            # started with 200 can still end in an error event.
            async for chunk in stream:
                received.append(chunk)
            text = b"".join(received).decode(errors="replace")
            if any("error" in event for event in _sse_events(text)):
                return "stream error", None
            return "ok", elapsed
    except (httpx.HTTPError, StopAsyncIteration) as exc:
        return type(exc).__name__, None


async def run_route(
    client: httpx.AsyncClient, name: str, url: str, headers: Dict[str, str], body: Dict
) -> Tally:
    tally = Tally()
    gate = asyncio.Semaphore(CONCURRENCY)

    async def one() -> None:
        async with gate:
            outcome, elapsed = await follow_up(client, url, headers, body)
        if outcome == "ok":
            tally.first_bytes.append(elapsed)
        elif outcome == "stall":
            tally.stalls += 1
        else:
            tally.error(outcome)
        done = len(tally.first_bytes) + tally.stalls + sum(tally.errors.values())
        print(f"\r{name}: {done}/{CALLS}", end="", file=sys.stderr, flush=True)

    await asyncio.gather(*(one() for _ in range(CALLS)))
    print(file=sys.stderr)
    return tally


def report(name: str, tally: Tally) -> None:
    times = sorted(tally.first_bytes)
    line = f"{name:7} calls={CALLS} stalls={tally.stalls} errors={tally.errors or 0}"
    if times:
        p95 = times[min(len(times) - 1, int(len(times) * 0.95))]
        line += (
            f" first-byte median={statistics.median(times):.1f}s p95={p95:.1f}s"
            f" max={times[-1]:.1f}s"
        )
    print(line)


async def main() -> None:
    t = target()
    print(
        f"{t.label}: model {MODEL}, {CALLS} follow-ups per route, stall = no first byte "
        f"within {LIMIT:.0f}s, {CONCURRENCY} at a time"
    )
    async with httpx.AsyncClient(timeout=httpx.Timeout(LIMIT + 300)) as client:
        if "native" in ROUTES:
            body = await native_conversation(client, t)
            url = f"{t.native_base}/models/{MODEL}:streamGenerateContent?alt=sse"
            report(
                "native", await run_route(client, "native", url, t.native_headers, body)
            )
        if "chat" in ROUTES:
            body = await chat_conversation(client, t)
            url = f"{t.chat_base}/chat/completions"
            report("chat", await run_route(client, "chat", url, t.chat_headers, body))


if __name__ == "__main__":
    asyncio.run(main())
