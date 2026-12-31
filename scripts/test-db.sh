#!/usr/bin/env bash
# Throwaway Postgres for the DB tests.
#   scripts/test-db.sh run -- <command...>   start, prepare, run the command, always stop
#   scripts/test-db.sh up | prepare | down   the same steps one at a time (state in .test-db/)
# "prepare" needs TEST_DATABASE_URL (set by "up", or by CI's postgres service): it recreates that
# database EMPTY, applies migrations/ to it and verifies it against the contract. Tests clone it.
# The container publishes only on 127.0.0.1 (TEST_PG_PORT, or a free port) and the password is
# random, passed through a private env file and the environment, never printed or put in argv.
set -euo pipefail

cd "$(dirname "$0")/.."
STATE_DIR=.test-db
IMAGE=${TEST_PG_IMAGE:-postgres:17-alpine}
DB_NAME=thehotel_test
export PRISMA_DISABLE_TELEMETRY=1 DO_NOT_TRACK=1 PRISMA_SKILLS_CHECK=0

log() { printf 'test-db: %s\n' "$*" >&2; }

quietly() {
  local out
  out=$(mktemp)
  if ! "$@" >"$out" 2>&1; then
    cat "$out" >&2
    rm -f "$out"
    return 1
  fi
  rm -f "$out"
}

up() {
  local dir=$1 name password port
  mkdir -p "$dir"
  chmod 700 "$dir"
  name="thehotel-test-$(date +%s)-$RANDOM"
  password=$(openssl rand -hex 24)
  (umask 077 && printf 'POSTGRES_PASSWORD=%s\n' "$password" >"$dir/pg.env")
  docker run --rm -d --name "$name" --env-file "$dir/pg.env" \
    -p "127.0.0.1:${TEST_PG_PORT:-}:5432" "$IMAGE" >/dev/null
  printf '%s\n' "$name" >"$dir/container"
  for _ in $(seq 1 60); do
    if docker exec "$name" pg_isready -q -U postgres -h 127.0.0.1 2>/dev/null; then break; fi
    sleep 1
  done
  docker exec "$name" pg_isready -q -U postgres -h 127.0.0.1
  port=$(docker port "$name" 5432/tcp | head -n1 | sed 's/.*://')
  (umask 077 && printf 'TEST_DATABASE_URL=postgresql://postgres:%s@127.0.0.1:%s/%s\n' \
    "$password" "$port" "$DB_NAME" >"$dir/url.env")
  log "started $name on 127.0.0.1:$port"
}

load_url() {
  local dir=$1
  if [[ -z "${TEST_DATABASE_URL:-}" && -f "$dir/url.env" ]]; then
    set -a
    # shellcheck disable=SC1091
    . "$dir/url.env"
    set +a
  fi
  if [[ -z "${TEST_DATABASE_URL:-}" ]]; then
    log "TEST_DATABASE_URL is not set; run 'scripts/test-db.sh up' first"
    exit 1
  fi
}

prepare() {
  node scripts/reset-database.mjs
  (
    export DATABASE_URL="$TEST_DATABASE_URL"
    quietly npx prisma db migrate --no-advance-ref
    quietly npx prisma db verify
  )
  log "migrated and verified an empty database"
}

down() {
  local dir=$1
  if [[ -f "$dir/container" ]]; then
    docker stop "$(cat "$dir/container")" >/dev/null 2>&1 || true
    log "stopped $(cat "$dir/container")"
  fi
  rm -rf "$dir"
}

case "${1:-}" in
  up) up "$STATE_DIR" ;;
  prepare) load_url "$STATE_DIR" && prepare ;;
  down) down "$STATE_DIR" ;;
  run)
    shift
    [[ "${1:-}" == "--" ]] && shift
    run_dir=$(mktemp -d)
    trap 'down "$run_dir"' EXIT
    up "$run_dir"
    unset TEST_DATABASE_URL
    load_url "$run_dir"
    export TEST_DATABASE_URL
    prepare
    "$@"
    ;;
  *)
    echo "usage: $0 run -- <command...> | up | prepare | down" >&2
    exit 2
    ;;
esac
