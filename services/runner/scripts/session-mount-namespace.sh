#!/bin/sh
# Run one program for a local session with no capabilities and, when the runner asks for it, inside
# a mount namespace that shows only the session's OWN drives.
#
# On the local provider the runner geesefs-mounts EVERY session's drives in its own mount namespace,
# and the harness runs as a descendant of the runner, so each session needs a view of its own.
#
# Two programs start through here: the sandbox-agent daemon, and the shell that restores the agent's
# own tools (it runs the agent's `.tools/setup.sh`). For the daemon this file takes the place of the
# binary, because the sandbox-agent library builds the daemon's argv itself and offers no hook to
# prepend a command. Everything session-specific arrives in the environment. Every step is an exec,
# so the program keeps this PID and process group and the callers' group kill still works.
#
# TWO jobs, and the second runs whether or not the first was asked for:
#
#   1. Build the private mount view (the `inside` stage below).
#   2. Drop every capability before the hand-over, so the program cannot change the view.
#
# The runner itself holds no capability. This script takes CAP_SYS_ADMIN for job 1 through
# `setpriv-sys-admin`, a copy of `setpriv` in the images that carries it as a FILE capability, and
# job 2 removes it again. The uid never changes, so an operator's own `user:` works the same way. The
# program cannot take the same route: --no-new-privs makes the kernel ignore file capabilities.
#
# Deliberately NOT unshared: the network namespace (the runner and the daemon talk over loopback)
# and the PID namespace. /tmp stays shared too, apart from other sessions' drives: the relay,
# telemetry, tool-MCP and codex-sqlite directories there are the runner-to-harness channel.
#
# A failure never falls back to an unisolated start. The runner asks for isolation only after its
# own probe built a namespace, and it reports the session as isolated, so a start without it would
# make that report false. A host that cannot isolate is handled by the runner, which then does not
# ask (see session-mount-namespace.ts).
set -eu

: "${AGENTA_SESSION_DAEMON_BINARY:?session-mount-namespace: no daemon binary}"

# The C library removes these when a program with a file capability starts (`setpriv-sys-admin`
# below), so the session's own values travel under another name until the capability is gone. It
# removes more names, such as GCONV_PATH, which make a program load code and must not come along.
# The script's own variables start with `_mns_`: a shell keeps the export flag of a name it inherits,
# so a plain `name` or `root` here would overwrite the session's variable of that name.
_mns_carried_names="LD_LIBRARY_PATH TMPDIR TZDIR LOCALDOMAIN RES_OPTIONS HOSTALIASES"

# Become the program, with no capability left and no way to gain one.
#
# The uid and gid do NOT change, so every file the agent writes has the ownership it had before.
# In the images the program runs as `node`: clearing the inheritable and ambient sets leaves it
# nothing after the exec, and --no-new-privs stops it earning any back through a setuid binary.
# --bounding-set=-all does the work when an operator runs the container as root, where an exec
# recomputes the permitted set FROM the bounding set. It needs CAP_SETPCAP, which `node` does not
# have; some libcap-ng versions ignore the flag then and others fail, so it is tried first.
drop_privileges_and_exec() {
    for _mns_name in $_mns_carried_names; do
        eval "_mns_value=\${AGENTA_SESSION_CARRIED_$_mns_name:-}"
        [ -n "$_mns_value" ] || continue
        export "$_mns_name=$_mns_value"
        unset "AGENTA_SESSION_CARRIED_$_mns_name"
    done
    if command -v setpriv >/dev/null 2>&1; then
        _mns_bounding="--bounding-set=-all"
        # The exit status alone proves nothing for root: without CAP_SETPCAP some versions report
        # success and remove nothing, so read the set back.
        _mns_check="true"
        [ "$(id -u)" != "0" ] || _mns_check="grep -Eq ^CapBnd:[[:space:]]*0+$ /proc/self/status"
        set -f
        # shellcheck disable=SC2086
        if ! setpriv "$_mns_bounding" $_mns_check 2>/dev/null; then
            if [ "$(id -u)" = "0" ]; then
                echo "[session-mount-namespace] ERROR: cannot remove the capabilities of a root agent." >&2
                exit 1
            fi
            _mns_bounding=""
        fi
        # Unquoted on purpose: an empty value must add no argument.
        # shellcheck disable=SC2086
        exec setpriv \
            --inh-caps=-all \
            --ambient-caps=-all \
            $_mns_bounding \
            --no-new-privs \
            "$AGENTA_SESSION_DAEMON_BINARY" "$@"
    fi
    # Not Linux (a developer running the runner on macOS): there are no capabilities to drop.
    if [ ! -e /proc/self/status ]; then
        exec "$AGENTA_SESSION_DAEMON_BINARY" "$@"
    fi
    echo "[session-mount-namespace] ERROR: setpriv is required to remove agent capabilities." >&2
    exit 1
}

# --- second stage: we are inside the new namespace, so build the view and hand over --- #
if [ "${AGENTA_SESSION_MOUNT_NAMESPACE_STAGE:-}" = "inside" ]; then
    unset AGENTA_SESSION_MOUNT_NAMESPACE_STAGE
    # The keep list is split on spaces below. Its paths are names, not patterns: a storage namespace
    # such as `ns[ab]` must not match a sibling folder.
    set -f
    # The mount table holds resolved paths. A keep path that goes through a symlink would not match
    # its own mount there, and the session would lose its drive.
    _mns_root="$(readlink -m "$AGENTA_SESSION_MOUNT_ROOT")"
    _mns_keep=""
    for _mns_path in ${AGENTA_SESSION_MOUNT_KEEP_PATHS:-}; do
        _mns_keep="$_mns_keep $(readlink -m "$_mns_path")"
    done

    is_kept() {
        for _mns_path in $_mns_keep; do
            [ "$_mns_path" = "$1" ] && return 0
        done
        return 1
    }

    # Drop this namespace's copy of every OTHER session's drive. Two reasons, and the cover below
    # answers neither. A session without a durable folder mounts its drives beside a scratch folder
    # in /tmp, outside the root. And a copy left under the cover keeps the other session's geesefs
    # process alive, credentials included, until THIS session ends.
    # The runner's own mounts are untouched: propagation is private.
    # Each call has a time limit: a drive whose process hangs must not stop this session's start.
    _mns_mounts="$(cat /proc/self/mountinfo)"
    while read -r _ _ _ _ _mns_target _mns_rest; do
        case "$_mns_rest" in
            *" - fuse.geesefs "*) ;;
            *) continue ;;
        esac
        if is_kept "$_mns_target" || timeout -s KILL 2 umount -l "$_mns_target" 2>/dev/null; then
            continue
        fi
        # A namespace owned by a NEW user namespace may not detach the mounts it inherited, so hide
        # the drive instead. The cover hides those under the root; a dead mount shows nothing.
        case "$_mns_target" in
            "$_mns_root"/*) ;;
            *) if timeout -s KILL 2 test -e "$_mns_target"; then mount -t tmpfs -o mode=0700,size=1M tmpfs "$_mns_target"; fi ;;
        esac
    done <<MOUNTS
$_mns_mounts
MOUNTS

    if [ -d "$_mns_root" ]; then
        # Park this session's own paths outside the root BEFORE covering it, because covering the
        # root makes them unreachable. A bind is a second reference to the same files, not a copy:
        # writes the runner makes through the original path stay visible here.
        # Not under TMPDIR, which can be a folder that the cover hides.
        _mns_holding="$(mktemp -d /tmp/agenta-session-mounts.XXXXXX)"
        _mns_index=0
        for _mns_path in $_mns_keep; do
            case "$_mns_path" in "$_mns_root"/*) ;; *) continue ;; esac
            _mns_index=$((_mns_index + 1))
            mkdir -p "$_mns_holding/$_mns_index"
            mount --bind "$_mns_path" "$_mns_holding/$_mns_index"
        done

        # One empty tmpfs over the shared root hides whatever is left there, such as the plain
        # folder of a session whose mount failed. 1777 matches the root the images create.
        mount -t tmpfs -o mode=1777 tmpfs "$_mns_root"

        # Rebuild this session's own paths inside the tmpfs, at the exact paths they had.
        _mns_index=0
        for _mns_path in $_mns_keep; do
            case "$_mns_path" in "$_mns_root"/*) ;; *) continue ;; esac
            _mns_index=$((_mns_index + 1))
            mkdir -p "$_mns_path"
            mount --bind "$_mns_holding/$_mns_index" "$_mns_path"
            umount "$_mns_holding/$_mns_index"
        done
        rm -rf "$_mns_holding"
    fi

    # The working folder this process inherited is still the one UNDER the cover, and `..` from
    # there walks the old tree. Enter it again by name, in the new view.
    cd "$PWD" 2>/dev/null || cd /

    drop_privileges_and_exec "$@"
fi

# --- first stage: pick a way into a private mount namespace --- #
# A run the runner could not isolate still goes through the capability drop.
if [ "${AGENTA_SESSION_MOUNT_ISOLATION:-0}" != "1" ]; then
    drop_privileges_and_exec "$@"
fi
: "${AGENTA_SESSION_MOUNT_ROOT:?session-mount-namespace: isolation was asked for without a root}"

AGENTA_SESSION_MOUNT_NAMESPACE_STAGE=inside
export AGENTA_SESSION_MOUNT_NAMESPACE_STAGE

# The ordinary path in the images.
# `--propagation private` stops a drive mounted later, for another session, from appearing here.
for _mns_name in $_mns_carried_names; do
    eval "_mns_value=\${$_mns_name:-}"
    [ -z "$_mns_value" ] || export "AGENTA_SESSION_CARRIED_$_mns_name=$_mns_value"
done
_mns_grant="setpriv-sys-admin --inh-caps=-all,+sys_admin --ambient-caps=-all,+sys_admin"
if $_mns_grant unshare --mount --propagation private true 2>/dev/null; then
    exec $_mns_grant unshare --mount --propagation private "$0" "$@"
fi

# A runner that already has the capability, such as one that runs as root outside the images.
if unshare --mount --propagation private true 2>/dev/null; then
    exec unshare --mount --propagation private "$0" "$@"
fi

# No CAP_SYS_ADMIN: the container was not given it, or forbids gaining it (no-new-privileges). A
# user namespace grants it inside itself. Map the current uid to ITSELF, never to 0: file ownership
# on the drive must not change, and Claude Code refuses --dangerously-skip-permissions as root.
# Where the host refuses this too, the exec fails and the session does not start.
exec unshare --user --keep-caps --map-user="$(id -u)" --map-group="$(id -g)" \
    --mount --propagation private "$0" "$@"
