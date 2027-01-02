#!/bin/sh
set -eu

# The agent profile does not serve the endpoint that this job calls.
if [ "${AGENTA_API_PROFILE:-full}" = "agent" ]; then
    echo "[$(date)] queries.sh skipped because AGENTA_API_PROFILE=agent"
    exit 0
fi

_trimmed_maintenance_key=$(printf '%s' "${AGENTA_MAINTENANCE_KEY:-}" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')
if [ -z "${_trimmed_maintenance_key}" ] || [ "${_trimmed_maintenance_key}" = "replace-me" ]; then
    echo "❌ AGENTA_MAINTENANCE_KEY is required and must not use the placeholder ('replace-me'). Generate one with: openssl rand -hex 32" >&2
    exit 1
fi
AGENTA_API_PRIVATE_URL="${AGENTA_API_PRIVATE_URL:-http://api:8001}"

echo "--------------------------------------------------------"
echo "[$(date)] queries.sh running from cron"

# Make POST request with bounded timeouts; decode curl/HTTP failures instead of
# masking them (mirrors api/ee/src/crons/{meters,events,spans}.sh).
# The header goes through stdin, so the key is in no process arguments.
# v0.133.9 runs nothing without `trigger_datetime`, and a rolling update can still reach
# it. Newer APIs ignore the parameter. Remove it in the release after v0.133.10.
RESPONSE=$(printf 'Authorization: Access %s\n' "${AGENTA_MAINTENANCE_KEY}" | curl \
    --max-time 30 \
    --connect-timeout 10 \
    -s \
    -w "\nHTTP_STATUS:%{http_code}\n" \
    -X POST \
    -H @- \
    "${AGENTA_API_PRIVATE_URL%/}/admin/evaluations/runs/refresh?trigger_datetime=$(date -u +%Y-%m-%dT%H:%M:00Z)" 2>&1) || CURL_EXIT=$?

if [ -n "${CURL_EXIT:-}" ]; then
    echo "❌ CURL failed with exit code: ${CURL_EXIT}"
    case ${CURL_EXIT} in
        6)  echo "   Could not resolve host" ;;
        7)  echo "   Failed to connect to host" ;;
        28) echo "   Operation timeout (exceeded 30s)" ;;
        52) echo "   Empty reply from server" ;;
        56) echo "   Failure in receiving network data" ;;
        *)  echo "   Unknown curl error" ;;
    esac
else
    echo "${RESPONSE}"
    HTTP_CODE=$(echo "${RESPONSE}" | grep "HTTP_STATUS:" | cut -d: -f2)
    # A refresh that ran nothing or failed also answers 200, with the status in the body.
    if [ "${HTTP_CODE}" = "200" ] && ! echo "${RESPONSE}" | grep -qE '"status":"(error|failure)"'; then
        echo "✅ Runs refresh completed successfully"
    else
        echo "❌ Runs refresh failed with HTTP ${HTTP_CODE}"
    fi
fi

echo "[$(date)] queries.sh done"
