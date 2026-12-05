#!/bin/bash
set -euo pipefail

run_script="$(cd "$(dirname "$0")/.." && pwd)/run.sh"
fixture=$(mktemp -d "${TMPDIR:-/tmp}/agenta-compose-env.XXXXXX")
trap 'rm -rf -- "$fixture"' EXIT

cd "$fixture"
mkdir -p hosting/docker-compose/oss config bin
cat > hosting/docker-compose/oss/docker-compose.gh.yml <<'YAML'
services:
  api:
    image: example.invalid/agenta-api
    env_file: ${ENV_FILE}
YAML
printf 'EXAMPLE=value\n' > hosting/docker-compose/oss/demo.env
cp hosting/docker-compose/oss/demo.env config/alternate.env

cat > bin/docker <<'BASH'
#!/bin/bash
set -euo pipefail
[[ "$1" == compose ]]
shift

compose_file=""
cli_env_file=""
while [[ $# -gt 0 ]]; do
    case "$1" in
        -f)
            compose_file="$2"
            shift 2
            ;;
        --env-file)
            cli_env_file="$2"
            shift 2
            ;;
        --profile)
            shift 2
            ;;
        *) break ;;
    esac
done

# Service env_file paths are resolved from the Compose file, not the shell.
service_env_file="$ENV_FILE"
if [[ "$service_env_file" != /* ]]; then
    service_env_file="$(dirname "$compose_file")/$service_env_file"
fi
[[ -f "$cli_env_file" && "$cli_env_file" -ef "$service_env_file" ]]

case "$1" in
    config) printf '{"services":{"api":{}}}\n' ;;
    up) printf 'Recreate uses the same env file in both places.\n' ;;
    *) exit 1 ;;
esac
BASH
chmod +x bin/docker

export PATH="$fixture/bin:$PATH"
export AGENTA_DEV_LICENSES_FILE="$fixture/no-dev-licenses"
for env_file in demo.env hosting/docker-compose/oss/demo.env config/alternate.env "$fixture/config/alternate.env"; do
    bash "$run_script" --oss --gh --no-local-overrides --env-file "$env_file" --recreate api
done
