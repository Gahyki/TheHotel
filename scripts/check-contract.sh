#!/usr/bin/env bash
# Fails when the committed contract artefacts are stale or the contract has no migration ending at it.
set -euo pipefail
cd "$(dirname "$0")/.."
export PRISMA_DISABLE_TELEMETRY=1 DO_NOT_TRACK=1 PRISMA_SKILLS_CHECK=0

npx prisma contract emit >/dev/null
if ! git diff --quiet -- src/db/contract.json src/db/contract.d.ts; then
  echo "contract artefacts are stale: run 'npm run contract:emit' and commit src/db/contract.*" >&2
  git --no-pager diff --stat -- src/db/contract.json src/db/contract.d.ts >&2
  exit 1
fi

hash=$(node -e "process.stdout.write(JSON.parse(require('node:fs').readFileSync('src/db/contract.json','utf8')).storage.storageHash)")
if ! grep -qs "\"to\": \"$hash\"" migrations/app/*/migration.json; then
  echo "no migration ends at contract $hash: plan one with 'npx prisma migration plan --from <last migration dir> --name <slug>'" >&2
  exit 1
fi

npx prisma migration check >/dev/null
echo "contract artefacts and migrations are current ($hash)"
