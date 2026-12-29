#!/usr/bin/env bash

set -euo pipefail

# shellcheck source=lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

install_error_trap

PROJECT_NAME="${RAILWAY_PROJECT_NAME:-agenta-oss-railway}"
ENV_NAME="${RAILWAY_ENVIRONMENT_NAME:-staging}"
SKIP_UNSETS="${CONFIGURE_SKIP_UNSETS:-false}"

POSTGRES_REF_NS="${RAILWAY_POSTGRES_REF_NS:-Postgres}"
REDIS_SERVICE="${RAILWAY_REDIS_SERVICE:-redis}"
# No defaults: this script writes these keys into every service, so a default would
# overwrite the values an environment already has. main() stops when one is missing.
AGENTA_CRYPT_KEY="${AGENTA_CRYPT_KEY:-}"
AGENTA_SERVICES_INTERNAL_KEY="${AGENTA_SERVICES_INTERNAL_KEY:-}"
AGENTA_RUNNER_TOKEN="${AGENTA_RUNNER_TOKEN:-}"
# The keys of the API's admin and maintenance routes. Only the api service gets them.
# resolve_private_port_keys keeps the values the environment has and creates new ones
# for a fresh environment.
AGENTA_ADMIN_KEY="${AGENTA_ADMIN_KEY:-}"
AGENTA_MAINTENANCE_KEY="${AGENTA_MAINTENANCE_KEY:-}"
# The key for the internal tokens of agent runs. Only the api service and the two workers
# get it. resolve_secret_token_key keeps or creates it in the same way.
AGENTA_SECRET_TOKEN_KEY="${AGENTA_SECRET_TOKEN_KEY:-}"
POSTGRES_PASSWORD="${POSTGRES_PASSWORD:-}"
AGENTA_STORE_ACCESS_KEY="${AGENTA_STORE_ACCESS_KEY:-}"
AGENTA_STORE_SECRET_KEY="${AGENTA_STORE_SECRET_KEY:-}"
AGENTA_STORE_BUCKET="${AGENTA_STORE_BUCKET:-agenta-store}"
AGENTA_STORE_SIGNING_KEY="${AGENTA_STORE_SIGNING_KEY:-}"
# Key the API sends to the SuperTokens core; the core reads the same value as API_KEYS.
SUPERTOKENS_API_KEY="${SUPERTOKENS_API_KEY:-}"
# RSA key the API signs its store web-identity token with; the bundled SeaweedFS verifies it
# against the API's JWKS.
AGENTA_STORE_JWT_PRIVATE_KEY="${AGENTA_STORE_JWT_PRIVATE_KEY:-}"

# Populated by resolve_railway_ids() after `railway link`. Used by the GraphQL
# variableCollectionUpsert path; left empty -> upsert_service_vars falls back
# to the CLI.
RAILWAY_PROJECT_ID=""
RAILWAY_ENVIRONMENT_ID=""
RAILWAY_STATUS_JSON=""

resolve_postgres_password() {
    if [ -n "$POSTGRES_PASSWORD" ]; then
        return 0
    fi

    local existing_password
    existing_password="$(railway_call variable list -k --service "$POSTGRES_REF_NS" --environment "$ENV_NAME" | grep '^POSTGRES_PASSWORD=' | cut -d= -f2- || true)"
    if [ -n "$existing_password" ]; then
        POSTGRES_PASSWORD="$existing_password"
    else
        POSTGRES_PASSWORD="$(openssl rand -hex 24)"
    fi
}

_store_variable_from_json() {
    local variables_json="$1"
    local key="$2"

    jq -r --arg key "$key" \
        '.[$key] // empty | select(type == "string" and length > 0)' \
        <<<"$variables_json"
}

# The API service's variables, read once by main(): the API service is the canonical
# durable copy of the shared credentials.
API_VARIABLES_JSON=""

read_api_variables() {
    API_VARIABLES_JSON="$(railway_call variable list --json --service api --environment "$ENV_NAME")"
    if ! jq -e 'type == "object"' >/dev/null 2>&1 <<<"$API_VARIABLES_JSON"; then
        printf "Unable to read the variables of the Railway API service.\n" >&2
        return 1
    fi
}

resolve_store_configuration() {
    local api_variables="$API_VARIABLES_JSON"

    if [ -z "$AGENTA_STORE_ACCESS_KEY" ]; then
        AGENTA_STORE_ACCESS_KEY="$(_store_variable_from_json "$api_variables" AGENTA_STORE_ACCESS_KEY)"
    fi
    if [ -z "$AGENTA_STORE_SECRET_KEY" ]; then
        AGENTA_STORE_SECRET_KEY="$(_store_variable_from_json "$api_variables" AGENTA_STORE_SECRET_KEY)"
    fi
    if [ -z "$AGENTA_STORE_SIGNING_KEY" ]; then
        AGENTA_STORE_SIGNING_KEY="$(_store_variable_from_json "$api_variables" AGENTA_STORE_SIGNING_KEY)"
    fi
    if [ -z "$AGENTA_STORE_JWT_PRIVATE_KEY" ]; then
        AGENTA_STORE_JWT_PRIVATE_KEY="$(_store_variable_from_json "$api_variables" AGENTA_STORE_JWT_PRIVATE_KEY)"
    fi

    AGENTA_STORE_ACCESS_KEY="${AGENTA_STORE_ACCESS_KEY:-$(openssl rand -hex 10)}"
    AGENTA_STORE_SECRET_KEY="${AGENTA_STORE_SECRET_KEY:-$(openssl rand -hex 32)}"
    AGENTA_STORE_SIGNING_KEY="${AGENTA_STORE_SIGNING_KEY:-$(openssl rand -base64 32)}"
    AGENTA_STORE_JWT_PRIVATE_KEY="${AGENTA_STORE_JWT_PRIVATE_KEY:-$(openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 2>/dev/null)}"

    printf "Mount storage credentials are configured for this Railway environment.\n"
}

# The key the API sends to the SuperTokens core. An explicit operator value wins;
# otherwise reuse the API service's current value, or generate one for a new project.
resolve_supertokens_api_key() {
    if [ -n "$SUPERTOKENS_API_KEY" ]; then
        return 0
    fi

    SUPERTOKENS_API_KEY="$(_store_variable_from_json "$API_VARIABLES_JSON" SUPERTOKENS_API_KEY)"
    SUPERTOKENS_API_KEY="${SUPERTOKENS_API_KEY:-$(openssl rand -hex 32)}"
}

# An explicit operator value wins; otherwise keep the API service's current value, or
# create one for a new project.
resolve_private_port_keys() {
    if [ -z "$AGENTA_ADMIN_KEY" ]; then
        AGENTA_ADMIN_KEY="$(_store_variable_from_json "$API_VARIABLES_JSON" AGENTA_ADMIN_KEY)"
    fi
    if [ -z "$AGENTA_MAINTENANCE_KEY" ]; then
        AGENTA_MAINTENANCE_KEY="$(_store_variable_from_json "$API_VARIABLES_JSON" AGENTA_MAINTENANCE_KEY)"
    fi

    AGENTA_ADMIN_KEY="${AGENTA_ADMIN_KEY:-$(openssl rand -hex 32)}"
    AGENTA_MAINTENANCE_KEY="${AGENTA_MAINTENANCE_KEY:-$(openssl rand -hex 32)}"
}

# An explicit operator value wins; otherwise keep the API service's current value, or
# create one for a project that has none.
resolve_secret_token_key() {
    if [ -z "$AGENTA_SECRET_TOKEN_KEY" ]; then
        AGENTA_SECRET_TOKEN_KEY="$(_store_variable_from_json "$API_VARIABLES_JSON" AGENTA_SECRET_TOKEN_KEY)"
    fi

    AGENTA_SECRET_TOKEN_KEY="${AGENTA_SECRET_TOKEN_KEY:-$(openssl rand -hex 32)}"
}

require_cmd() {
    if ! command -v "$1" >/dev/null 2>&1; then
        printf "Missing required command: %s\n" "$1" >&2
        exit 1
    fi
}

require_railway_auth() {
    if [ -n "${RAILWAY_API_TOKEN:-}" ] || [ -n "${RAILWAY_TOKEN:-}" ]; then
        return 0
    fi

    railway whoami >/dev/null 2>&1 || {
        printf "Railway authentication is required. Set RAILWAY_API_TOKEN or run railway login.\n" >&2
        exit 1
    }
}

# resolve_railway_ids: cache the project/environment IDs and status JSON used by
# the GraphQL variableCollectionUpsert path. No-op (CLI fallback) when there is
# no API token or the IDs cannot be resolved.
resolve_railway_ids() {
    [ -n "${RAILWAY_API_TOKEN:-}" ] || return 0
    RAILWAY_STATUS_JSON="$(railway_call status --json 2>/dev/null || true)"
    [ -n "$RAILWAY_STATUS_JSON" ] || return 0
    RAILWAY_PROJECT_ID="$(printf '%s' "$RAILWAY_STATUS_JSON" | jq -r '.id // empty' 2>/dev/null || true)"
    RAILWAY_ENVIRONMENT_ID="$(printf '%s' "$RAILWAY_STATUS_JSON" \
        | jq -r --arg e "$ENV_NAME" '[.environments.edges[].node | select(.name==$e) | .id][0] // empty' 2>/dev/null || true)"
    if [ -z "$RAILWAY_PROJECT_ID" ] || [ -z "$RAILWAY_ENVIRONMENT_ID" ]; then
        printf "Note: could not resolve Railway project/environment IDs; using CLI variable set.\n" >&2
        RAILWAY_PROJECT_ID=""
    fi
}

# _service_id <service-name> -> serviceId, from the cached status JSON.
_service_id() {
    printf '%s' "$RAILWAY_STATUS_JSON" | jq -r --arg n "$1" --arg e "$ENV_NAME" \
        '[.environments.edges[].node | select(.name==$e)
          | .serviceInstances.edges[].node | select(.serviceName==$n) | .serviceId][0] // empty' 2>/dev/null || true
}

# _refresh_status_json: re-fetch the cached status snapshot; keep the old one
# if the fetch fails so a transient error cannot blank out working IDs.
_refresh_status_json() {
    local fresh
    fresh="$(railway_call status --json 2>/dev/null || true)"
    [ -n "$fresh" ] && RAILWAY_STATUS_JSON="$fresh"
}

# _service_id_with_retry <service-name> -> serviceId (empty when unresolved).
# A service bootstrap created seconds earlier may not be visible in the status
# snapshot yet (bootstrap→configure eventual-consistency race), so re-fetch the
# snapshot and retry a few times before giving up. First-try hits (the normal
# case) cost zero extra API calls and zero sleeps.
_service_id_with_retry() {
    local service="$1" svc_id attempt
    local attempts="${RAILWAY_SERVICE_RESOLVE_ATTEMPTS:-6}"
    local delay="${RAILWAY_SERVICE_RESOLVE_DELAY:-5}"

    for ((attempt = 1; attempt <= attempts; attempt++)); do
        svc_id="$(_service_id "$service")"
        if [ -n "$svc_id" ]; then
            printf '%s' "$svc_id"
            return 0
        fi
        if [ "$attempt" -lt "$attempts" ]; then
            printf "Service id for '%s' not in status snapshot yet; re-fetching in %ds (attempt %d/%d)\n" \
                "$service" "$delay" "$attempt" "$attempts" >&2
            sleep "$delay"
            _refresh_status_json
        fi
    done
    # Empty output: the caller falls back to the CLI path.
    return 0
}

# _cli_set_vars <service> KEY=VALUE ...
# CLI-path variable set. "Service '<name>' not found" seconds after bootstrap
# created it is the same eventual-consistency race, so retry that specific
# failure a couple of times instead of failing the deploy on the first hit.
# Other failures surface immediately (railway_call already retries transient
# network errors internally).
_cli_set_vars() {
    local service="$1"
    shift
    local attempts="${RAILWAY_CLI_SET_ATTEMPTS:-3}"
    local delay="${RAILWAY_SERVICE_RESOLVE_DELAY:-5}"
    local try output

    for ((try = 1; try <= attempts; try++)); do
        if output="$(railway_call variable set --service "$service" --environment "$ENV_NAME" --skip-deploys "$@" 2>&1)"; then
            return 0
        fi
        if [ "$try" -lt "$attempts" ] && printf '%s' "$output" | grep -qi "not found"; then
            printf "railway variable set: service '%s' not visible yet, retrying in %ds (attempt %d/%d)\n" \
                "$service" "$delay" "$try" "$attempts" >&2
            sleep "$delay"
            continue
        fi
        [ -n "$output" ] && printf '%s\n' "$output" >&2
        if printf '%s' "$output" | grep -qi "not found"; then
            printf "Service '%s' is missing from the Railway environment — bootstrap likely failed to create it.\n" "$service" >&2
            printf "Fix: use 'Re-run all jobs' (re-running only failed jobs skips the green setup job, so bootstrap never gets a chance to recreate the missing service).\n" >&2
        fi
        return 1
    done
}

# _vars_to_json KEY=VALUE ... -> {"KEY":"VALUE",...}  (split on the first '=')
_vars_to_json() {
    # Through standard input: other processes can read the arguments of a command.
    printf '%s\0' "$@" \
        | jq -Rsc 'split("\u0000")[:-1] | map(index("=") as $i | {(.[:$i]): .[$i + 1:]}) | add // {}'
}

# upsert_service_vars <service> KEY=VALUE ...
# Sets all given variables for a service in ONE variableCollectionUpsert
# (skipDeploys) via the GraphQL API — Railway's recommended path, which avoids
# the CLI fanning out to one slow variableUpsert per key. Falls back to the CLI
# when no API token / IDs are available. Reference values like
# ${{Postgres.POSTGRES_PASSWORD}} are stored verbatim and resolved by Railway at
# render time, exactly as with the CLI.
upsert_service_vars() {
    local service="$1"
    shift
    [ "$#" -gt 0 ] || return 0

    if [ -z "${RAILWAY_API_TOKEN:-}" ] || [ -z "$RAILWAY_PROJECT_ID" ]; then
        _cli_set_vars "$service" "$@"
        return $?
    fi

    local svc_id
    svc_id="$(_service_id_with_retry "$service")"
    if [ -z "$svc_id" ]; then
        # Name didn't match the cached status JSON (e.g. unexpected casing). Don't
        # hard-fail the deploy where the CLI's --service would have worked; fall
        # back to it.
        printf "Could not resolve service id for '%s'; falling back to CLI variable set.\n" "$service" >&2
        _cli_set_vars "$service" "$@"
        return $?
    fi

    # replace:false makes the merge intent explicit: configure.sh calls set_vars
    # then set_optional_vars for the same service and relies on accumulation.
    # (Verified the API already defaults to merge, but pinning it avoids any
    # future default change silently wiping earlier variables.)
    local vars_json payload
    vars_json="$(_vars_to_json "$@")"
    payload="$(jq -c \
        --arg p "$RAILWAY_PROJECT_ID" \
        --arg e "$RAILWAY_ENVIRONMENT_ID" \
        --arg s "$svc_id" \
        '{query: "mutation($input: VariableCollectionUpsertInput!){ variableCollectionUpsert(input: $input) }",
          variables: {input: {projectId: $p, environmentId: $e, serviceId: $s, skipDeploys: true, replace: false, variables: .}}}' <<<"$vars_json")"

    _railway_graphql "$payload" >/dev/null
}

set_vars() {
    local service="$1"
    shift
    upsert_service_vars "$service" "$@"
}

set_optional_vars() {
    local service="$1"
    shift

    local args=()
    local kv
    for kv in "$@"; do
        if [ -n "${kv#*=}" ]; then
            args+=("$kv")
        fi
    done

    if [ "${#args[@]}" -gt 0 ]; then
        upsert_service_vars "$service" "${args[@]}"
    fi
}

# Removes settings that must not stay on a service, whatever CONFIGURE_SKIP_UNSETS says,
# then reads the service's variables back and stops when one of them is still there.
# Prints names only.
remove_required_vars() {
    local service="$1"
    shift

    local key
    for key in "$@"; do
        railway_call variable delete "$key" --service "$service" --environment "$ENV_NAME" >/dev/null 2>&1 || true
    done

    local present
    if ! present="$(railway_call variable list -k --service "$service" --environment "$ENV_NAME")"; then
        echo "Could not read the variables of $service to check that these are removed: $*" >&2
        return 1
    fi
    local left=()
    for key in "$@"; do
        if grep -q "^${key}=" <<<"$present"; then
            left+=("$key")
        fi
    done
    if [ "${#left[@]}" -gt 0 ]; then
        echo "$service still has ${left[*]}. Remove them from $service in Railway, then run this again." >&2
        return 1
    fi
}

# cron needs only what template.json gives it. Every other name that the template knows,
# for any service, goes, and so do the names that only an older release gave to cron. A
# name that is in neither is the operator's own: it stays, and a line on stderr names it.
# The settings of Railway itself (RAILWAY_*) stay too, but not its two tokens.
remove_unread_cron_vars() {
    local template names own cron_vars
    template="$(dirname "${BASH_SOURCE[0]}")/../template/template.json"
    names="$(railway_call variable list --json --service cron --environment "$ENV_NAME" \
        | jq -c --slurpfile template "$template" '
            $template[0].services as $services
            | ["RAILWAY_API_TOKEN", "RAILWAY_TOKEN"] as $tokens
            | ([$services[] | ((.variables // {} | keys) + (.optionalVariables // []))[]]
               + ["ALEMBIC_CFG_PATH_CORE", "ALEMBIC_CFG_PATH_TRACING", "AGENTA_LICENSE_KEY",
                  "AGENTA_TELEMETRY_ENABLED", "AGENTA_AUTH_KEY"] + $tokens) as $known
            | [keys[] | select((startswith("RAILWAY_") | not) or IN($tokens[]))]
              - ($services.cron.variables | keys)
            | {own: (. - $known)} + {remove: (. - (. - $known))}')" || return 1
    own="$(jq -r '.own | join(" ")' <<<"$names")"
    if [ -n "$own" ]; then
        printf 'cron has settings that the Railway template of Agenta does not know: %s\n' "$own" >&2
        printf 'cron does not need them. If one of them is a key or a password, remove it from cron in Railway.\n' >&2
    fi
    cron_vars="$(jq -r '.remove[]' <<<"$names")"
    # shellcheck disable=SC2086
    [ -z "$cron_vars" ] || remove_required_vars cron $cron_vars
}

# empty_former_auth_key: Agenta no longer uses AGENTA_AUTH_KEY, and the API and the workers
# refuse to start while it has a value. The images that run now can still need it. Railway has
# no way to delete a variable without a possible deploy, so store an empty value, which starts
# no deploy. The CLI lists a sealed variable as a comment, without its value.
empty_former_auth_key() {
    local service try present
    for service in web-mobile api worker-streams worker-queues alembic; do
        # The second read checks that the old value is gone.
        for try in 1 2; do
            present="$(railway_call variable list -k --service "$service" --environment "$ENV_NAME")" || {
                echo "Could not read the variables of $service to look for AGENTA_AUTH_KEY." >&2
                return 1
            }
            grep -qE '^(AGENTA_AUTH_KEY=.|# AGENTA_AUTH_KEY is sealed)' <<<"$present" || continue 2
            [ "$try" = 2 ] || set_vars "$service" AGENTA_AUTH_KEY= || return 1
        done
        echo "$service still has a value in AGENTA_AUTH_KEY, or the variable is sealed. Delete it in Railway, then run this script again." >&2
        return 1
    done
}

unset_vars() {
    if [ "$SKIP_UNSETS" = "true" ]; then
        return 0
    fi

    local service="$1"
    shift

    local key
    for key in "$@"; do
        railway_call variable delete "$key" --service "$service" --environment "$ENV_NAME" >/dev/null 2>&1 || true
    done
}

set_healthcheck() {
    local service="$1"
    local path="$2"
    railway_call environment edit --environment "$ENV_NAME" --service-config "$service" healthcheckPath "$path" --message "set healthcheck for ${service}" --json >/dev/null
}

# clear_healthcheck <service>: remove a healthcheck an earlier run of this
# script stored. Dropping a set_healthcheck call does not undo what is already
# on the environment, so the two services that must carry no healthcheck are
# cleared explicitly on every run.
#
# This goes through the API rather than `railway environment edit
# --service-config`: serviceInstanceUpdate with an empty healthcheckPath is
# the write template/apply.sh makes, and it was confirmed against the live
# preview template. The CLI's dot-path form is reported to no-op silently on
# deploy settings (railwayapp/cli issue 1119), and healthcheckPath is one.
#
# The value is read back afterwards, so a write that does not stick fails the
# run instead of leaving a service that can never turn green while the script
# prints "Configuration completed".
clear_healthcheck() {
    local service="$1" svc_id live

    if [ -z "${RAILWAY_API_TOKEN:-}" ] || [ -z "$RAILWAY_ENVIRONMENT_ID" ]; then
        printf "Cannot clear the healthcheck for '%s': RAILWAY_API_TOKEN and a resolved environment id are required.\n" \
            "$service" >&2
        return 1
    fi

    svc_id="$(_service_id_with_retry "$service")"
    if [ -z "$svc_id" ]; then
        printf "Could not resolve the service id for '%s' to clear its healthcheck.\n" "$service" >&2
        return 1
    fi

    _railway_graphql "$(jq -nc --arg s "$svc_id" --arg e "$RAILWAY_ENVIRONMENT_ID" \
        '{query: "mutation($s: String!, $e: String!, $in: ServiceInstanceUpdateInput!){ serviceInstanceUpdate(serviceId: $s, environmentId: $e, input: $in) }",
          variables: {s: $s, e: $e, in: {healthcheckPath: ""}}}')" >/dev/null || return 1

    live="$(_railway_graphql "$(jq -nc --arg id "$RAILWAY_ENVIRONMENT_ID" \
        '{query: "query($id: String!){ environment(id: $id){ serviceInstances { edges { node { serviceName healthcheckPath } } } } }",
          variables: {id: $id}}')" \
        | jq -r --arg n "$service" \
            '.data.environment.serviceInstances.edges[].node | select(.serviceName == $n) | .healthcheckPath // ""' \
        | head -n1)"

    if [ -n "$live" ]; then
        printf "Healthcheck for '%s' is still '%s' after the clear; Railway did not apply the write.\n" \
            "$service" "$live" >&2
        return 1
    fi
    printf "Healthcheck cleared for '%s'.\n" "$service"
}

# Stops before any change when a key is unset, blank or the placeholder `replace-me`.
# The API and workers refuse to start with such a value, and writing it would replace
# the value the environment already has. Export the environment's current values
# (or new ones from `openssl rand -hex 32` for a new environment) and run again.
require_configured_keys() {
    local name value missing=""
    for name in AGENTA_CRYPT_KEY AGENTA_SERVICES_INTERNAL_KEY AGENTA_RUNNER_TOKEN; do
        # Trim the whole value (newlines too) for the check only; the key itself is unchanged.
        value="${!name}"
        value="${value#"${value%%[![:space:]]*}"}"
        value="${value%"${value##*[![:space:]]}"}"
        if [ -z "$value" ] || [ "$value" = "replace-me" ]; then
            missing="$missing $name"
        fi
    done
    if [ -n "$missing" ]; then
        printf "ERROR: these keys are unset, blank or 'replace-me':%s\n" "$missing" >&2
        printf "Export the values the environment already uses (keep AGENTA_CRYPT_KEY unchanged, or stored secrets become unreadable). For a new environment, generate each one with: openssl rand -hex 32\n" >&2
        exit 1
    fi
}

# The API, the queue worker and the runner refuse to start when the default sandbox provider is not
# in the enabled list. Stop before any service gets such a pair.
require_enabled_default_provider() {
    local enabled default
    enabled="$(printf '%s' "${AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS:-local}" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')"
    default="$(printf '%s' "${AGENTA_RUNNER_DEFAULT_SANDBOX_PROVIDER:-local}" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')"
    # `inprocess` is enabled together with `daytona`.
    case ",$enabled," in *,daytona,*) enabled="$enabled,inprocess" ;; esac
    case ",$enabled," in
        *",$default,"*) ;;
        *)
            printf "AGENTA_RUNNER_DEFAULT_SANDBOX_PROVIDER is '%s', which is not in AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS ('%s'). Set both.\n" "$default" "$enabled" >&2
            exit 1
            ;;
    esac
}

main() {
    require_cmd railway
    require_enabled_default_provider
    require_railway_auth

    require_configured_keys

    railway_call link --project "$PROJECT_NAME" --environment "$ENV_NAME" --json >/dev/null

    # Resolve IDs for the GraphQL variableCollectionUpsert path (after link, so
    # the project/environment/services exist and are linked).
    resolve_railway_ids

    # The API service is the canonical durable copy. Explicit operator values win;
    # otherwise reuse the current values and generate only what a fresh project lacks.
    read_api_variables
    resolve_store_configuration
    resolve_supertokens_api_key
    resolve_private_port_keys
    resolve_secret_token_key

    railway_call domain --service gateway --json >/dev/null 2>&1 || true

    local public_domain_ref
    public_domain_ref='${{gateway.RAILWAY_PUBLIC_DOMAIN}}'

    local pg_user_ref
    pg_user_ref="\${{${POSTGRES_REF_NS}.POSTGRES_USER}}"
    local pg_password_ref
    pg_password_ref="\${{${POSTGRES_REF_NS}.POSTGRES_PASSWORD}}"
    local pg_host_ref
    pg_host_ref="\${{${POSTGRES_REF_NS}.RAILWAY_PRIVATE_DOMAIN}}"
    local pg_port_ref
    pg_port_ref="\${{${POSTGRES_REF_NS}.PGPORT}}"
    local agent_runner_host_ref
    agent_runner_host_ref='${{runner.RAILWAY_PRIVATE_DOMAIN}}'
    local agent_runner_url
    agent_runner_url="http://${agent_runner_host_ref}:8765"
    local services_internal_url
    services_internal_url='http://${{services.RAILWAY_PRIVATE_DOMAIN}}:8080'

    local seaweedfs_host_ref
    seaweedfs_host_ref='${{seaweedfs.RAILWAY_PRIVATE_DOMAIN}}'
    local seaweedfs_endpoint_url
    seaweedfs_endpoint_url="http://${seaweedfs_host_ref}:8333"

    # The store's OIDC IAM fetches the API's JWKS over the private network to verify the
    # web-identity token. SCRIPT_NAME=/api prefixes the route, so the issuer carries /api
    # and the JWKS lands at <issuer>/.well-known/jwks.json (api also publishes the /api/ alias).
    local store_jwt_issuer
    store_jwt_issuer="http://api.railway.internal:8000/api"

    local pg_async_core
    pg_async_core="postgresql+asyncpg://${pg_user_ref}:${pg_password_ref}@${pg_host_ref}:${pg_port_ref}/agenta_oss_core"
    local pg_async_tracing
    pg_async_tracing="postgresql+asyncpg://${pg_user_ref}:${pg_password_ref}@${pg_host_ref}:${pg_port_ref}/agenta_oss_tracing"
    local pg_sync_supertokens
    pg_sync_supertokens="postgresql://${pg_user_ref}:${pg_password_ref}@${pg_host_ref}:${pg_port_ref}/agenta_oss_supertokens"

    # bootstrap.sh creates web-mobile with every environment. An environment
    # bootstrapped before that may still lack it, and web-mobile is the only
    # frontend: the gateway sends / and /m to it. Require it and point at the fix.
    if ! railway service web-mobile >/dev/null 2>&1; then
        printf "Service 'web-mobile' is missing from the Railway environment, and it is the only frontend.\n" >&2
        printf "Fix: re-run bootstrap.sh for this environment to create web-mobile, then re-run configure.sh.\n" >&2
        exit 1
    fi

    set_vars web-mobile \
        AGENTA_WEB_URL="https://${public_domain_ref}" \
        AGENTA_API_URL="https://${public_domain_ref}/api" \
        AGENTA_SERVICES_URL="https://${public_domain_ref}/services" \
        AGENTA_CRYPT_KEY="$AGENTA_CRYPT_KEY"

    set_optional_vars web-mobile \
        "POSTHOG_API_KEY=${POSTHOG_API_KEY:-}" \
        "SENDGRID_API_KEY=${SENDGRID_API_KEY:-}" \
        "AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS=${AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS:-local}"

    unset_vars web-mobile AGENTA_MOBILE_GATE AGENTA_MOBILE_REVERSE_GATE AGENTA_MOBILE_ENABLED AGENTA_LICENSE PORT SCRIPT_NAME REDIS_URI REDIS_URI_VOLATILE REDIS_URI_DURABLE SUPERTOKENS_CONNECTION_URI AGENTA_API_INTERNAL_URL ALEMBIC_CFG_PATH_CORE ALEMBIC_CFG_PATH_TRACING

    set_vars api \
        AGENTA_WEB_URL="https://${public_domain_ref}" \
        AGENTA_API_URL="https://${public_domain_ref}/api" \
        AGENTA_SERVICES_URL="https://${public_domain_ref}/services" \
        AGENTA_SERVICES_INTERNAL_URL="$services_internal_url" \
        AGENTA_API_PRIVATE_PORT=8001 \
        AGENTA_ADMIN_KEY="$AGENTA_ADMIN_KEY" \
        AGENTA_MAINTENANCE_KEY="$AGENTA_MAINTENANCE_KEY" \
        AGENTA_SECRET_TOKEN_KEY="$AGENTA_SECRET_TOKEN_KEY" \
        AGENTA_CRYPT_KEY="$AGENTA_CRYPT_KEY" \
        AGENTA_SERVICES_INTERNAL_KEY="$AGENTA_SERVICES_INTERNAL_KEY" \
        POSTGRES_URI_CORE="$pg_async_core" \
        POSTGRES_URI_TRACING="$pg_async_tracing" \
        POSTGRES_URI_SUPERTOKENS="$pg_sync_supertokens" \
        SUPERTOKENS_API_KEY="$SUPERTOKENS_API_KEY" \
        AGENTA_RUNNER_INTERNAL_URL="$agent_runner_url" \
        AGENTA_RUNNER_TOKEN="$AGENTA_RUNNER_TOKEN" \
        AGENTA_STORE_ENDPOINT_URL="$seaweedfs_endpoint_url" \
        AGENTA_STORE_ACCESS_KEY="$AGENTA_STORE_ACCESS_KEY" \
        AGENTA_STORE_SECRET_KEY="$AGENTA_STORE_SECRET_KEY" \
        AGENTA_STORE_BUCKET="$AGENTA_STORE_BUCKET" \
        AGENTA_STORE_SIGNING_KEY="$AGENTA_STORE_SIGNING_KEY" \
        AGENTA_STORE_JWT_ISSUER="$store_jwt_issuer" \
        AGENTA_STORE_JWT_PRIVATE_KEY="$AGENTA_STORE_JWT_PRIVATE_KEY" \
        AGENTA_DEPLOYMENT_METHOD=railway \
        RAILWAY_DEPLOYMENT_DRAINING_SECONDS=930

    unset_vars api AGENTA_LICENSE PORT SCRIPT_NAME REDIS_URI REDIS_URI_VOLATILE REDIS_URI_DURABLE SUPERTOKENS_CONNECTION_URI AGENTA_API_INTERNAL_URL ALEMBIC_CFG_PATH_CORE ALEMBIC_CFG_PATH_TRACING

    # The API, the queue worker and the services container read the same sandbox settings as the
    # runner, so all of them get the same values.
    set_optional_vars api \
        "AGENTA_SECRETS_KMS_KEY_NAME=${AGENTA_SECRETS_KMS_KEY_NAME:-}" \
        "AGENTA_SECRETS_LOCAL_KEY_ALLOWED=${AGENTA_SECRETS_LOCAL_KEY_ALLOWED:-}" \
        "AGENTA_UNSANDBOXED_CODE_ALLOWED=${AGENTA_UNSANDBOXED_CODE_ALLOWED:-}" \
        "AGENTA_SERVICES_CODE_SANDBOX_RUNNER=${AGENTA_SERVICES_CODE_SANDBOX_RUNNER:-}" \
        "AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS=${AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS:-local}" \
        "AGENTA_RUNNER_DEFAULT_SANDBOX_PROVIDER=${AGENTA_RUNNER_DEFAULT_SANDBOX_PROVIDER:-local}" \
        "COMPOSIO_API_KEY=${COMPOSIO_API_KEY:-}" \
        "AGENTA_STORE_NAMESPACE=${AGENTA_STORE_NAMESPACE:-}" \
        "AGENTA_TELEMETRY_INSTANCE_KIND=${AGENTA_TELEMETRY_INSTANCE_KIND:-}"

    # The bundled store's entrypoint reads these to generate s3.json + iam.json. JWT_ISSUER is
    # the API URL its OIDC IAM fetches the JWKS from (it does NOT hold the private key).
    set_vars seaweedfs \
        AGENTA_STORE_ACCESS_KEY="$AGENTA_STORE_ACCESS_KEY" \
        AGENTA_STORE_SECRET_KEY="$AGENTA_STORE_SECRET_KEY" \
        AGENTA_STORE_BUCKET="$AGENTA_STORE_BUCKET" \
        AGENTA_STORE_SIGNING_KEY="$AGENTA_STORE_SIGNING_KEY" \
        AGENTA_STORE_JWT_ISSUER="$store_jwt_issuer"

    # The services program does not read the admin, encryption, database or store settings
    # (see the services environment in the Compose files), so services does not get them,
    # and a project that had them loses them.
    set_vars services \
        AGENTA_WEB_URL="https://${public_domain_ref}" \
        AGENTA_API_URL="https://${public_domain_ref}/api" \
        AGENTA_SERVICES_URL="https://${public_domain_ref}/services" \
        AGENTA_SERVICES_INTERNAL_KEY="$AGENTA_SERVICES_INTERNAL_KEY" \
        AGENTA_RUNNER_INTERNAL_URL="$agent_runner_url" \
        AGENTA_RUNNER_TOKEN="$AGENTA_RUNNER_TOKEN"

    unset_vars services AGENTA_LICENSE PORT SCRIPT_NAME REDIS_URI REDIS_URI_VOLATILE REDIS_URI_DURABLE SUPERTOKENS_CONNECTION_URI ALEMBIC_CFG_PATH_CORE ALEMBIC_CFG_PATH_TRACING AGENTA_API_INTERNAL_URL AGENTA_STORE_ENDPOINT_URL AGENTA_STORE_BUCKET

    remove_required_vars services AGENTA_AUTH_KEY AGENTA_CRYPT_KEY SUPERTOKENS_API_KEY POSTGRES_URI_CORE POSTGRES_URI_TRACING POSTGRES_URI_SUPERTOKENS AGENTA_STORE_ACCESS_KEY AGENTA_STORE_SECRET_KEY AGENTA_STORE_SIGNING_KEY

    set_optional_vars services \
        "AGENTA_UNSANDBOXED_CODE_ALLOWED=${AGENTA_UNSANDBOXED_CODE_ALLOWED:-}" \
        "AGENTA_SERVICES_CODE_SANDBOX_RUNNER=${AGENTA_SERVICES_CODE_SANDBOX_RUNNER:-}" \
        "AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS=${AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS:-local}" \
        "AGENTA_RUNNER_DEFAULT_SANDBOX_PROVIDER=${AGENTA_RUNNER_DEFAULT_SANDBOX_PROVIDER:-local}" \
        "DAYTONA_API_KEY=${DAYTONA_API_KEY:-}" \
        "DAYTONA_API_URL=${DAYTONA_API_URL:-}" \
        "DAYTONA_TARGET=${DAYTONA_TARGET:-}" \
        "DAYTONA_SNAPSHOT=${DAYTONA_SNAPSHOT:-}" \
        "DAYTONA_SNAPSHOT_CODE=${DAYTONA_SNAPSHOT_CODE:-}"

    set_vars runner \
        AGENTA_RUNNER_HOST=0.0.0.0 \
        AGENTA_RUNNER_PORT=8765 \
        AGENTA_RUNNER_TOKEN="$AGENTA_RUNNER_TOKEN" \
        AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS="${AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS:-local}" \
        AGENTA_RUNNER_DEFAULT_SANDBOX_PROVIDER="${AGENTA_RUNNER_DEFAULT_SANDBOX_PROVIDER:-local}" \
        AGENTA_STORE_ENDPOINT_URL="$seaweedfs_endpoint_url" \
        AGENTA_STORE_ACCESS_KEY="$AGENTA_STORE_ACCESS_KEY" \
        AGENTA_STORE_SECRET_KEY="$AGENTA_STORE_SECRET_KEY" \
        AGENTA_STORE_BUCKET="$AGENTA_STORE_BUCKET" \
        AGENTA_STORE_SIGNING_KEY="$AGENTA_STORE_SIGNING_KEY"
    # Railway does not expose Linux capabilities via the CLI; enable FUSE for geesefs
    # on the runner service via Settings → Linux Capabilities (SYS_ADMIN, /dev/fuse).

    set_optional_vars runner \
        "AGENTA_UNSANDBOXED_CODE_ALLOWED=${AGENTA_UNSANDBOXED_CODE_ALLOWED:-}" \
        "AGENTA_API_URL=${AGENTA_API_URL:-}" \
        "AGENTA_API_KEY=${AGENTA_API_KEY:-}" \
        "AGENTA_RUNNER_DAYTONA_API_KEY=${AGENTA_RUNNER_DAYTONA_API_KEY:-}" \
        "AGENTA_RUNNER_DAYTONA_API_URL=${AGENTA_RUNNER_DAYTONA_API_URL:-}" \
        "AGENTA_RUNNER_DAYTONA_TARGET=${AGENTA_RUNNER_DAYTONA_TARGET:-}" \
        "AGENTA_RUNNER_DAYTONA_SNAPSHOT=${AGENTA_RUNNER_DAYTONA_SNAPSHOT:-}" \
        "AGENTA_RUNNER_DAYTONA_IMAGE=${AGENTA_RUNNER_DAYTONA_IMAGE:-}" \
        "AGENTA_RUNNER_LIVE_FRAMES=${AGENTA_RUNNER_LIVE_FRAMES:-}"

    # Do NOT list the runner's AGENTA_RUNNER_DAYTONA_* vars here: unset_vars always deletes,
    # which previously wiped a Daytona-configured runner's credentials right after setting them.
    unset_vars runner AGENTA_LICENSE SCRIPT_NAME REDIS_URI REDIS_URI_VOLATILE REDIS_URI_DURABLE SUPERTOKENS_CONNECTION_URI POSTGRES_URI_CORE POSTGRES_URI_TRACING POSTGRES_URI_SUPERTOKENS

    set_vars worker-streams \
        AGENTA_WEB_URL="https://${public_domain_ref}" \
        AGENTA_SERVICES_URL="https://${public_domain_ref}/services" \
        AGENTA_SERVICES_INTERNAL_URL="$services_internal_url" \
        AGENTA_SECRET_TOKEN_KEY="$AGENTA_SECRET_TOKEN_KEY" \
        AGENTA_CRYPT_KEY="$AGENTA_CRYPT_KEY" \
        POSTGRES_URI_CORE="$pg_async_core" \
        POSTGRES_URI_TRACING="$pg_async_tracing" \
        POSTGRES_URI_SUPERTOKENS="$pg_sync_supertokens" \
        SUPERTOKENS_API_KEY="$SUPERTOKENS_API_KEY"

    unset_vars worker-streams AGENTA_LICENSE REDIS_URI REDIS_URI_VOLATILE REDIS_URI_DURABLE SUPERTOKENS_CONNECTION_URI ALEMBIC_CFG_PATH_CORE ALEMBIC_CFG_PATH_TRACING AGENTA_API_URL AGENTA_API_INTERNAL_URL PORT SCRIPT_NAME

    set_optional_vars worker-streams \
        "AGENTA_SECRETS_KMS_KEY_NAME=${AGENTA_SECRETS_KMS_KEY_NAME:-}" \
        "AGENTA_SECRETS_LOCAL_KEY_ALLOWED=${AGENTA_SECRETS_LOCAL_KEY_ALLOWED:-}" \
        "AGENTA_TELEMETRY_INSTANCE_KIND=${AGENTA_TELEMETRY_INSTANCE_KIND:-}"

    set_vars worker-queues \
        AGENTA_WEB_URL="https://${public_domain_ref}" \
        AGENTA_SERVICES_URL="https://${public_domain_ref}/services" \
        AGENTA_SERVICES_INTERNAL_URL="$services_internal_url" \
        AGENTA_SECRET_TOKEN_KEY="$AGENTA_SECRET_TOKEN_KEY" \
        AGENTA_CRYPT_KEY="$AGENTA_CRYPT_KEY" \
        POSTGRES_URI_CORE="$pg_async_core" \
        POSTGRES_URI_TRACING="$pg_async_tracing" \
        POSTGRES_URI_SUPERTOKENS="$pg_sync_supertokens" \
        SUPERTOKENS_API_KEY="$SUPERTOKENS_API_KEY"

    unset_vars worker-queues AGENTA_LICENSE REDIS_URI REDIS_URI_VOLATILE REDIS_URI_DURABLE SUPERTOKENS_CONNECTION_URI ALEMBIC_CFG_PATH_CORE ALEMBIC_CFG_PATH_TRACING AGENTA_API_URL AGENTA_API_INTERNAL_URL PORT SCRIPT_NAME

    set_optional_vars worker-queues \
        "AGENTA_SECRETS_KMS_KEY_NAME=${AGENTA_SECRETS_KMS_KEY_NAME:-}" \
        "AGENTA_SECRETS_LOCAL_KEY_ALLOWED=${AGENTA_SECRETS_LOCAL_KEY_ALLOWED:-}" \
        "AGENTA_UNSANDBOXED_CODE_ALLOWED=${AGENTA_UNSANDBOXED_CODE_ALLOWED:-}" \
        "AGENTA_SERVICES_CODE_SANDBOX_RUNNER=${AGENTA_SERVICES_CODE_SANDBOX_RUNNER:-}" \
        "AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS=${AGENTA_RUNNER_ENABLED_SANDBOX_PROVIDERS:-local}" \
        "AGENTA_RUNNER_DEFAULT_SANDBOX_PROVIDER=${AGENTA_RUNNER_DEFAULT_SANDBOX_PROVIDER:-local}" \
        "AGENTA_TELEMETRY_INSTANCE_KIND=${AGENTA_TELEMETRY_INSTANCE_KIND:-}"

    # The scheduled jobs only call the private port with the maintenance key.
    set_vars cron \
        AGENTA_API_PRIVATE_URL=http://api.railway.internal:8001 \
        AGENTA_MAINTENANCE_KEY="$AGENTA_MAINTENANCE_KEY"

    remove_unread_cron_vars

    set_vars alembic \
        AGENTA_WEB_URL="https://${public_domain_ref}" \
        AGENTA_API_URL="https://${public_domain_ref}/api" \
        AGENTA_SERVICES_URL="https://${public_domain_ref}/services" \
        AGENTA_CRYPT_KEY="$AGENTA_CRYPT_KEY" \
        POSTGRES_URI_CORE="$pg_async_core" \
        POSTGRES_URI_TRACING="$pg_async_tracing" \
        POSTGRES_URI_SUPERTOKENS="$pg_sync_supertokens"

    unset_vars alembic AGENTA_LICENSE REDIS_URI REDIS_URI_VOLATILE REDIS_URI_DURABLE SUPERTOKENS_CONNECTION_URI ALEMBIC_CFG_PATH_CORE ALEMBIC_CFG_PATH_TRACING AGENTA_API_INTERNAL_URL PORT SCRIPT_NAME

    set_optional_vars alembic \
        "AGENTA_SECRETS_KMS_KEY_NAME=${AGENTA_SECRETS_KMS_KEY_NAME:-}" \
        "AGENTA_SECRETS_LOCAL_KEY_ALLOWED=${AGENTA_SECRETS_LOCAL_KEY_ALLOWED:-}"

    # The core reads its key from API_KEYS; the API and workers read it as SUPERTOKENS_API_KEY.
    set_vars supertokens \
        POSTGRES_URI_SUPERTOKENS="$pg_sync_supertokens" \
        POSTGRESQL_CONNECTION_URI="$pg_sync_supertokens" \
        API_KEYS="$SUPERTOKENS_API_KEY"

    if railway service "$REDIS_SERVICE" >/dev/null 2>&1; then
        set_vars "$REDIS_SERVICE" \
            RAILWAY_RUN_UID=0 \
            RAILWAY_RUN_GID=0
    fi

    resolve_postgres_password

    set_vars "$POSTGRES_REF_NS" \
        PGDATA=/var/lib/postgresql/data/pgdata \
        PGHOST=postgres.railway.internal \
        PGDATABASE=railway \
        PGUSER=postgres \
        PGPASSWORD="$POSTGRES_PASSWORD" \
        PGPORT=5432 \
        POSTGRES_DB=railway \
        POSTGRES_USER=postgres \
        POSTGRES_PASSWORD="$POSTGRES_PASSWORD" \
        SSL_CERT_DAYS=820 \
        RAILWAY_DEPLOYMENT_DRAINING_SECONDS=60

    set_healthcheck api "/health"
    set_healthcheck services "/health"

    # Two services must have NO healthcheck, and both are cleared rather than
    # merely left unset, because an earlier run of this script may have stored
    # one. The template declares the same policy (template/template.json).
    #
    # gateway: it proxies / to web-mobile, which answers / with a 307
    # redirect to /m (web/mobile/next.config.ts). Railway counts a 307 as a
    # failed probe, so the deployment never goes green. The gateway can carry
    # a healthcheck again once the wrapper image serves its own 200 endpoint,
    # for example location = /healthz.
    #
    # runner: it serves /health, but on AGENTA_RUNNER_PORT (8765), not on the
    # port Railway probes, so Railway cannot reach it. Dropped from the
    # template in 9fcbcec9d6 for that reason.
    clear_healthcheck gateway
    clear_healthcheck runner

    # Last, because an earlier step can start a deploy of the old images, which need the key.
    empty_former_auth_key

    printf "Configuration completed for project '%s' environment '%s'\n" "$PROJECT_NAME" "$ENV_NAME"
}

# Run main only when executed; a test sources the file to call one function.
if [ "${BASH_SOURCE[0]}" = "$0" ]; then
    main "$@"
fi
