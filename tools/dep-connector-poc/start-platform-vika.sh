#!/usr/bin/env bash
set -eu

require_native_ov="${DEP_REQUIRE_NATIVE_OV:-0}"
case "$require_native_ov" in
  0) ;;
  1)
    if [[ "${OV_SUPERAGENT_CONFIG:-}" != /* ||
          ! -f "$OV_SUPERAGENT_CONFIG" || ! -r "$OV_SUPERAGENT_CONFIG" ]]; then
      echo 'Native OV requires OV_SUPERAGENT_CONFIG to name an absolute, readable Vika manifest.' >&2
      exit 1
    fi
    ;;
  *)
    echo 'DEP_REQUIRE_NATIVE_OV must be 0 or 1.' >&2
    exit 1
    ;;
esac

mkdir -p /runtime/home /runtime/work /runtime/data
if [ ! -f /app/.dep-installed ]; then
  cp -a /upstream/. /app/
  npm ci --ignore-scripts --no-audit --no-fund
  touch /app/.dep-installed
fi

if [ "$require_native_ov" = "1" ]; then
  # Use the same native manifest and OV authentication check as Vika's installer.
  node /app/packages/cli/src/check-ov.mjs
fi

if [ "${DEP_ENABLE_BOUND_FOLLOWUPS:-0}" = "1" ] || [ "${DEP_ENABLE_BOUND_STOP:-0}" = "1" ]; then
  export DEP_PINNED_TASK_MANAGER=/app/packages/daemon/src/tasks.mjs
  export DEP_STATE_DIR="${DEP_RUNTIME_DATA:-/runtime/data}/dep-state"
  node --import /dep-tools/bound-followup-preload.mjs /app/packages/daemon/src/main.mjs &
else
  node /app/packages/daemon/src/main.mjs &
fi
daemon_pid=$!
bridge_pid=
cleanup() {
  kill "$daemon_pid" 2>/dev/null || true
  if [ -n "$bridge_pid" ]; then kill "$bridge_pid" 2>/dev/null || true; fi
  wait || true
}
trap cleanup EXIT
trap 'exit 143' TERM INT
for attempt in $(seq 1 40); do
  if curl -fsS http://127.0.0.1:18497/health >/dev/null 2>&1; then break; fi
  if ! kill -0 "$daemon_pid" 2>/dev/null || [ "$attempt" -eq 40 ]; then exit 1; fi
  sleep 1
done
node /dep-tools/platform-bridge.mjs &
bridge_pid=$!
wait -n "$daemon_pid" "$bridge_pid"
