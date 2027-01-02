#!/bin/sh
set -eu

# The agent profile does not serve the endpoint that this job calls.
if [ "${AGENTA_API_PROFILE:-full}" = "agent" ]; then
    echo "[$(date)] meters.sh skipped because AGENTA_API_PROFILE=agent"
    exit 0
fi

_trimmed_maintenance_key=$(printf '%s' "${AGENTA_MAINTENANCE_KEY:-}" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')
if [ -z "${_trimmed_maintenance_key}" ] || [ "${_trimmed_maintenance_key}" = "replace-me" ]; then
    echo "❌ AGENTA_MAINTENANCE_KEY is required and must not use the placeholder ('replace-me'). Generate one with: openssl rand -hex 32" >&2
    exit 1
fi
AGENTA_API_PRIVATE_URL="${AGENTA_API_PRIVATE_URL:-http://api:8001}"

echo "--------------------------------------------------------"
echo "[$(date)] meters.sh running from cron"

# Make POST request with 15 minute timeout
# The header goes through stdin, so the key is in no process arguments.
RESPONSE=$(printf 'Authorization: Access %s\n' "${AGENTA_MAINTENANCE_KEY}" | curl \
    --max-time 900 \
    --connect-timeout 10 \
    -s \
    -w "\nHTTP_STATUS:%{http_code}\n" \
    -X POST \
    -H @- \
    "${AGENTA_API_PRIVATE_URL%/}/admin/billing/usage/report" 2>&1) || CURL_EXIT=$?

if [ -n "${CURL_EXIT:-}" ]; then
    echo "❌ CURL failed with exit code: ${CURL_EXIT}"
    case ${CURL_EXIT} in
        6)  echo "   Could not resolve host" ;;
        7)  echo "   Failed to connect to host" ;;
        28) echo "   Operation timeout (exceeded 900s / 15 minutes)" ;;
        52) echo "   Empty reply from server (server closed connection)" ;;
        56) echo "   Failure in receiving network data" ;;
        *)  echo "   Unknown curl error" ;;
    esac
else
    echo "${RESPONSE}"
    HTTP_CODE=$(echo "${RESPONSE}" | grep "HTTP_STATUS:" | cut -d: -f2)
    if [ "${HTTP_CODE}" = "200" ]; then
        echo "✅ Report completed successfully"
    else
        echo "❌ Report failed with HTTP ${HTTP_CODE}"
    fi
fi

echo "[$(date)] meters.sh done"
