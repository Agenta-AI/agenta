# End every sign-in session in the bundled SuperTokens core.
# Run it inside the Agenta API container: python - [--dry-run] < end_all_sessions.py
# It reads the core address and key from the API's own settings. It prints counts only.
import json
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

from oss.src.utils.env import env

BASE = env.supertokens.uri_core.rstrip("/")
KEY = env.supertokens.api_key or ""
DRY_RUN = "--dry-run" in sys.argv


def call(method, path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    headers = {"Content-Type": "application/json"}
    if KEY:
        headers["api-key"] = KEY
    for attempt in range(5):
        request = urllib.request.Request(
            BASE + path, data=data, method=method, headers=headers
        )
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                return json.loads(response.read())
        except urllib.error.HTTPError as error:
            if error.code == 429:
                time.sleep(2 * (attempt + 1))
                continue
            raise SystemExit(f"core answered {error.code} on {path.split('?')[0]}")
    raise SystemExit("core kept answering 429")


users = sessions = 0
token = None
while True:
    query = {"limit": 500, "timeJoinedOrder": "ASC"}
    if token:
        query["paginationToken"] = token
    page = call("GET", "/users?" + urllib.parse.urlencode(query))
    for user in page.get("users", []):
        user_id = user.get("id") or (user.get("user") or {}).get("id")
        users += 1
        if DRY_RUN:
            found = call(
                "GET",
                "/recipe/session/user?"
                + urllib.parse.urlencode(
                    {"userId": user_id, "fetchAcrossAllTenants": "true"}
                ),
            )
            sessions += len(found.get("sessionHandles", []))
        else:
            removed = call(
                "POST",
                "/recipe/session/remove",
                {"userId": user_id, "revokeAcrossAllTenants": True},
            )
            sessions += len(removed.get("sessionHandlesRevoked", []))
    token = page.get("nextPaginationToken")
    if not token:
        break

action = "sessions found" if DRY_RUN else "sessions ended"
print(f"users checked: {users}, {action}: {sessions}")
