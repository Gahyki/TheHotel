#!/usr/bin/env bash
# Plants one leak of each kind in a scratch repository and expects the guard to catch it.
# Leak strings are assembled at run time so this file itself stays clean.
set -euo pipefail

guard="$(cd "$(dirname "$0")" && pwd)/check-no-leaks.sh"
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
cd "$scratch"
git init -q
git config user.name tester
git config user.email tester@example.com
printf 'clean text with https://registry.npmjs.org/ and postgresql://user:password@127.0.0.1/db\n' >README.md
git add README.md
git commit -qm 'start'

domain="internal.example"
export LEAK_GUARD_EXTRA_HASHES
LEAK_GUARD_EXTRA_HASHES=$(printf '%s' "$domain" | sha256sum | cut -c1-64)

failures=0
expect_clean() {
  if ! "$guard" "$@" >/dev/null 2>&1; then
    echo "FAIL: expected clean: $*"
    failures=$((failures + 1))
  fi
}
expect_caught() {
  local name=$1 file=$2 content=$3 want=$4 output
  printf '%s\n' "$content" >"$file"
  git add "$file"
  if output=$("$guard" 2>&1); then
    echo "FAIL: $name was not caught"
    failures=$((failures + 1))
  elif [[ "$output" != *"$want"* ]]; then
    echo "FAIL: $name reported as: $output"
    failures=$((failures + 1))
  else
    echo "ok: $name"
  fi
  git rm -qf "$file"
}

expect_clean
slash=/
expect_caught 'machine path' notes.md "see ${slash}home${slash}someone${slash}repo" 'absolute machine path'
expect_caught 'temp path' notes.md "built in ${slash}tmp${slash}build-1" 'absolute machine path'
expect_caught 'local path' notes.md "see ${slash}local${slash}someone${slash}x" 'absolute machine path'
if [[ $(hostname | wc -c) -gt 4 ]]; then
  expect_caught 'hostname' notes.md "ran on $(hostname)" "this machine's hostname"
fi
expect_caught 'internal domain' notes.md "docs at https://wiki.svc.${domain}/page" 'denied internal domain'
expect_caught 'registry' package-lock.json "{ \"resolved\": \"https://npm.${domain}/a/-/a-1.0.0.tgz\" }" 'lockfile entry'
expect_caught 'aws key' notes.md "key AKIA$(printf 'Q%.0s' {1..16})" 'AWS access key'
expect_caught 'private key' notes.md "-----BEGIN RSA PRIVATE"" KEY-----" 'private key'
expect_caught 'url password' notes.md "postgresql://app:s3cr3t""-value@127.0.0.1/db" 'password in a URL'

git commit -q --allow-empty -m "mention wiki.${domain}"
if "$guard" --history >/dev/null 2>&1; then
  echo "FAIL: commit message leak was not caught"
  failures=$((failures + 1))
else
  echo "ok: commit message"
fi
expect_clean

if [[ $failures -gt 0 ]]; then
  echo "$failures leak guard test(s) failed"
  exit 1
fi
echo "leak guard tests passed"
