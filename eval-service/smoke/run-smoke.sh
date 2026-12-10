#!/usr/bin/env bash
# Issue #74 phase 1 — end-to-end smoke:
#   start the eval service -> run the standalone Java client -> stop the service.
# Requires: python3, and javac/java on PATH (or JAVA_HOME set).
# The client targets Java 8 (the platform compile target): it is compiled
# with -source 8 -target 8 and uses HttpURLConnection only.
set -euo pipefail
cd "$(dirname "$0")/.."

if [ -n "${JAVA_HOME:-}" ]; then
  JAVAC="$JAVA_HOME/bin/javac"; JAVA="$JAVA_HOME/bin/java"
else
  JAVAC="$(command -v javac)"; JAVA="$(command -v java)"
fi

VENV="${EVAL_VENV:-.venv}"
if [ ! -x "$VENV/bin/python" ]; then
  python3 -m venv "$VENV"
  "$VENV/bin/pip" install -q -r requirements-freeze.txt
fi

PORT="${EVAL_PORT:-8091}"
"$VENV/bin/uvicorn" app.main:app --host 127.0.0.1 --port "$PORT" &
SERVER_PID=$!
trap 'kill $SERVER_PID 2>/dev/null || true' EXIT

for i in $(seq 1 30); do
  if curl -sf "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then break; fi
  sleep 1
done

mkdir -p smoke/classes
"$JAVAC" -encoding UTF-8 -source 8 -target 8 -d smoke/classes smoke/EvalServiceSmoke.java
"$JAVA" -cp smoke/classes EvalServiceSmoke "http://127.0.0.1:$PORT"
