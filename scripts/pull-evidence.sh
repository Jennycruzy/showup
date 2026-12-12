#!/usr/bin/env bash
# Copies the engine's evidence file from the server into the repository's evidence folder.
# The server only writes rows for deposits labelled OURS or JUDGE.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="${1:-/opt/showup/data/evidence/runs.jsonl}"
mkdir -p "$ROOT/evidence"
cp "$SRC" "$ROOT/evidence/runs.jsonl"
echo "evidence/runs.jsonl: $(wc -l < "$ROOT/evidence/runs.jsonl") rows"
