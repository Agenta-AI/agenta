#!/usr/bin/env bash
# Fill the bundled store keys in an env file with values generated for this installation.
#
# Usage: hosting/docker-compose/store-keys.sh <env-file>
#
# Acts only when the env file selects the bundled store (AGENTA_STORE_SIGNING_KEY is set). It
# replaces placeholder values of AGENTA_STORE_ACCESS_KEY, AGENTA_STORE_SECRET_KEY and
# AGENTA_STORE_SIGNING_KEY and adds AGENTA_STORE_JWT_PRIVATE_KEY when it is missing. Values that
# are already set are kept, so running it again changes nothing. It never prints a key.
set -euo pipefail

env_file="${1:?usage: store-keys.sh <env-file>}"
[[ -f "$env_file" ]] || { echo "Env file not found: $env_file" >&2; exit 1; }

# The signing key that older dev env examples shipped. Treat it as a placeholder.
old_dev_signing_key="dGhpcy1pcy1hLXNpZ25pbmcta2V5LWZvci1tb3VudHM="

current() {
    # Last uncommented assignment wins, as in Docker Compose. Reads the snapshot taken under the
    # lock and strips a trailing carriage return, surrounding quotes and a trailing # comment.
    printf '%s\n' "$snapshot" | sed -n "s/^[[:space:]]*$1=//p" | tail -n 1 |
        sed -E -e 's/\r$//' -e 's/^"([^"]*)"[[:space:]]*(#.*)?$/\1/;t' -e "s/^'([^']*)'[[:space:]]*(#.*)?\$/\\1/;t" \
            -e 's/[[:space:]]+#.*$//' -e 's/[[:space:]]+$//'
}

is_placeholder() {
    [[ -z "$1" || "$1" == "replace-me" || "$1" == "$old_dev_signing_key" ]]
}

generate() {
    local value
    value="$("$@")" || { echo "Could not generate a store key with: $1" >&2; exit 1; }
    [[ -n "$value" ]] || { echo "Generated an empty store key with: $1" >&2; exit 1; }
    printf '%s' "$value"
}

pem_line() {
    # One line with literal \n, which Docker Compose expands inside double quotes.
    local pem
    pem="$(openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 2>/dev/null)" || return 1
    [[ "$pem" == "-----BEGIN PRIVATE KEY-----"* ]] || return 1
    printf '"%s"' "$(printf '%s\n' "$pem" | awk '{printf "%s\\n", $0}')"
}

fill() {
    # The trailing x keeps the final newlines, which command substitution would drop.
    snapshot="$(cat "$env_file" && printf x)" || { echo "Could not read $env_file" >&2; exit 1; }
    snapshot="${snapshot%x}"
    [[ -z "$snapshot" || "$snapshot" == *$'\n' ]] || snapshot+=$'\n'
    grep -q "^[[:space:]]*AGENTA_STORE_SIGNING_KEY=" <<<"$snapshot" || return 0
    [[ -n "$(current AGENTA_STORE_SIGNING_KEY)" ]] || return 0

    local -a names=() values=()
    is_placeholder "$(current AGENTA_STORE_ACCESS_KEY)" && names+=(AGENTA_STORE_ACCESS_KEY)
    is_placeholder "$(current AGENTA_STORE_SECRET_KEY)" && names+=(AGENTA_STORE_SECRET_KEY)
    is_placeholder "$(current AGENTA_STORE_SIGNING_KEY)" && names+=(AGENTA_STORE_SIGNING_KEY)
    [[ -z "$(current AGENTA_STORE_JWT_PRIVATE_KEY)" ]] && names+=(AGENTA_STORE_JWT_PRIVATE_KEY)
    ((${#names[@]})) || return 0

    command -v openssl >/dev/null || { echo "openssl is required to generate the store keys." >&2; exit 1; }
    local name
    for name in "${names[@]}"; do
        case "$name" in
            AGENTA_STORE_ACCESS_KEY) values+=("$(generate openssl rand -hex 16)") ;;
            AGENTA_STORE_SECRET_KEY) values+=("$(generate openssl rand -hex 32)") ;;
            AGENTA_STORE_SIGNING_KEY) values+=("$(generate openssl rand -base64 32)") ;;
            AGENTA_STORE_JWT_PRIVATE_KEY) values+=("$(generate pem_line)") ;;
        esac
    done

    # Write a full copy, then replace the env file in one step.
    local pattern status=0
    tmp="$(mktemp "${env_file}.XXXXXX")"
    pattern="^[[:space:]]*($(IFS='|'; echo "${names[*]}"))="
    printf '%s' "$snapshot" | grep -Ev "$pattern" >"$tmp" || status=$?
    ((status <= 1)) || { echo "Could not write $tmp" >&2; exit 1; }
    local i
    for i in "${!names[@]}"; do
        printf '%s=%s\n' "${names[$i]}" "${values[$i]}" >>"$tmp"
    done
    chmod 600 "$tmp"
    mv "$tmp" "$env_file"
    tmp=""
    echo "Generated ${names[*]} in $env_file"
}

tmp=""
lock_dir=""
cleanup() {
    [[ -z "$tmp" ]] || rm -f "$tmp"
    [[ -z "$lock_dir" ]] || rmdir "$lock_dir"
}
trap cleanup EXIT

umask 077
# Two starts at the same time must not write different keys. flock is not on macOS, so fall back
# to a lock directory there.
if command -v flock >/dev/null; then
    exec 9<"$env_file"
    flock 9
else
    for _ in $(seq 60); do
        mkdir "${env_file}.store-keys.lock" 2>/dev/null && { lock_dir="${env_file}.store-keys.lock"; break; }
        sleep 1
    done
    [[ -n "$lock_dir" ]] || { echo "Could not lock $env_file" >&2; exit 1; }
fi
fill
