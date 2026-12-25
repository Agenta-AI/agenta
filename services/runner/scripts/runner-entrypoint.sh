#!/bin/sh
# Start the runner with an ambient CAP_SYS_ADMIN, without root.
#
# Why this exists. The runner starts everything a local session runs in its own mount namespace
# (scripts/session-mount-namespace.sh), so that one session cannot reach another session's drive.
# Creating a mount namespace needs CAP_SYS_ADMIN. The compose files and the Helm chart give the
# CONTAINER that capability, but the process of an image that declares `USER node` starts with none.
#
# The images hold a copy of `setpriv`, named `setpriv-sys-admin`, that carries the capability as a FILE capability. Through it
# this script puts the capability in the ambient set, which survives every later exec. The uid does
# not change, so file ownership does not either, and an operator's own `user:` works the same way.
#
# The copy is no way back to the capability for an agent: session-mount-namespace.sh starts every
# agent with no-new-privs, and the kernel ignores file capabilities under it.
#
# Usage: runner-entrypoint.sh <command> [args...]
set -eu

# Probe in a disposable child. The grant fails where the container does not have SYS_ADMIN or sets
# no-new-privs. The runner then starts as before; it measures and reports what it cannot isolate.
if setpriv-sys-admin --inh-caps=-all,+sys_admin --ambient-caps=-all,+sys_admin true 2>/dev/null; then
    exec setpriv-sys-admin --inh-caps=-all,+sys_admin --ambient-caps=-all,+sys_admin "$@"
fi
exec "$@"
