#!/usr/bin/env bash
# Finds the commit that workflow 02 publishes, and checks every condition
# before the publish job can wait for approval.
#
# Input (environment):
#   VERSION            version to publish, X.Y.Z
#   REPOSITORY         owner/name of this repository
#   OWNER              owner of this repository
#   GITHUB_REF         must be refs/heads/main
#   SENDER             login of the account that started the run (shown only)
#   GITHUB_OUTPUT, GITHUB_STEP_SUMMARY
#   GH_TOKEN           read-only token for gh
#
# Output (GITHUB_OUTPUT): version, sha, make_latest.
#
# Tests: test_find_release.py in this folder.

set -euo pipefail

fail() {
    echo "::error::$*"
    exit 1
}

[ "${GITHUB_REF:-}" = "refs/heads/main" ] || fail "Run this workflow on refs/heads/main, not on '${GITHUB_REF:-}'."
[[ "${VERSION:-}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "The version must look like 1.2.3."

tag="v$VERSION"
branch="release/$tag"
environment="release-publish"

# The approval gate. GitHub creates a missing environment without any rule
# when a job names it, so check the rules before the publish job starts.
env_json="$(gh api "repos/$REPOSITORY/environments/$environment")" ||
    fail "The environment $environment does not exist."
jq -e '
    .can_admins_bypass == false
    and .deployment_branch_policy == {"protected_branches": false, "custom_branch_policies": true}
    and ([.protection_rules[]? | select(.type == "required_reviewers") | (.reviewers // []) | length] | add // 0) > 0
' <<<"$env_json" >/dev/null ||
    fail "The environment $environment must have a required reviewer, a custom branch policy and no administrator bypass."
policies="$(gh api "repos/$REPOSITORY/environments/$environment/deployment-branch-policies")" ||
    fail "Cannot read the branch policies of $environment."
jq -e '[.branch_policies[]? | [.name, (.type // "branch")]] == [["main", "branch"]]' <<<"$policies" >/dev/null ||
    fail "The environment $environment must accept only the branch main."

# The release pull request: head branch release/vX.Y.Z of this repository,
# base main, merged. Exactly one must match.
pulls="$(gh api -X GET "repos/$REPOSITORY/pulls" \
    -f state=closed -f base=main -f head="$OWNER:$branch" -f per_page=100)"
merged="$(jq -c --arg branch "$branch" --arg repo "$REPOSITORY" \
    '[.[] | select(.merged_at != null
                   and .base.ref == "main"
                   and .head.ref == $branch
                   and .head.repo.full_name == $repo)]' <<<"$pulls")"
count="$(jq 'length' <<<"$merged")"
[ "$count" = "1" ] || fail "Expected one merged pull request from $branch into main, found $count."
sha="$(jq -r '.[0].merge_commit_sha' <<<"$merged")"
pr_url="$(jq -r '.[0].html_url' <<<"$merged")"
[[ "$sha" =~ ^[0-9a-f]{40}$ ]] || fail "The merge commit hash is not valid."

# The commit must be on main.
status="$(gh api "repos/$REPOSITORY/compare/$sha...refs/heads/main" | jq -r .status)"
case "$status" in
    identical | ahead) ;;
    *) fail "The commit $sha is not on main ($status)." ;;
esac

# A tag from an earlier, partly failed run is accepted only if it is a
# lightweight tag on the same commit. The publish job checks this again.
if tag_json="$(gh api "repos/$REPOSITORY/git/ref/tags/$tag" 2>/dev/null)"; then
    jq -e --arg sha "$sha" '.object.type == "commit" and .object.sha == $sha' <<<"$tag_json" >/dev/null ||
        fail "The tag $tag exists and does not point at $sha."
    tag_note="exists already on this commit"
else
    tag_note="will be created"
fi

# Every version that workflow 01 sets must be the version to publish.
file_at() {
    gh api "repos/$REPOSITORY/contents/$1?ref=$sha" | jq -r .content | base64 -d
}
check_version() {
    [ "$2" = "$3" ] || fail "$1 at $sha has version '$2', not '$3'."
}
for file in sdks/python/pyproject.toml clients/python/pyproject.toml api/pyproject.toml services/pyproject.toml; do
    check_version "$file" "$(file_at "$file" | sed -n 's/^version *= *"\(.*\)"/\1/p' | head -1)" "$VERSION"
done
for file in web/package.json web/mobile/package.json web/packages/agenta-api-client/package.json; do
    check_version "$file" "$(file_at "$file" | jq -r .version)" "$VERSION"
done
chart="$(file_at hosting/kubernetes/helm/Chart.yaml)"
check_version "hosting/kubernetes/helm/Chart.yaml version" \
    "$(sed -n 's/^version: *//p' <<<"$chart" | head -1)" "$VERSION"
check_version "hosting/kubernetes/helm/Chart.yaml appVersion" \
    "$(sed -n 's/^appVersion: *"\{0,1\}\([^"]*\)"\{0,1\}/\1/p' <<<"$chart" | head -1)" "$tag"

# Mark the release "Latest" only if no published release has a higher version.
make_latest=true
if latest_json="$(gh api "repos/$REPOSITORY/releases/latest" 2>/dev/null)"; then
    latest="$(jq -r .tag_name <<<"$latest_json")"
    latest="${latest#v}"
    if [[ "$latest" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] &&
        [ "$(printf '%s\n%s\n' "$latest" "$VERSION" | sort -V | tail -1)" != "$VERSION" ]; then
        make_latest=false
    fi
fi

{
    echo "version=$VERSION"
    echo "sha=$sha"
    echo "make_latest=$make_latest"
} >>"$GITHUB_OUTPUT"
{
    echo "### Release to publish"
    echo
    echo "- Version: \`$tag\` (tag $tag_note; marked Latest: $make_latest)"
    echo "- Commit: \`$sha\`"
    echo "- Release pull request: $pr_url"
    echo "- Started by: \`${SENDER:-unknown}\`"
    echo
    echo "Approve the \"publish\" job only if this commit and this pull request are the release you reviewed."
} >>"$GITHUB_STEP_SUMMARY"
