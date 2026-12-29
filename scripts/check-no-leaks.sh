#!/usr/bin/env bash
# Fails if tracked files (or the given files) contain anything that must not reach a public repo:
# absolute machine paths, this machine's hostname, denied internal domains, lockfile entries from a
# registry other than npmjs or GitHub, or secrets. --history also scans every commit's message and
# author/committer lines.
#   scripts/check-no-leaks.sh [--history] [file...]
# Denied domains are kept as SHA-256 hashes of their registrable suffix so this file names none.
# LEAK_GUARD_EXTRA_HASHES adds more (space separated).
set -euo pipefail

history=0
if [[ "${1:-}" == "--history" ]]; then
  history=1
  shift
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

if [[ $# -gt 0 ]]; then
  printf '%s\n' "$@" >"$work/files"
else
  git ls-files --cached --others --exclude-standard >"$work/files"
fi
if [[ $history -eq 1 ]] && git rev-parse -q --verify HEAD >/dev/null; then
  git log --format='commit %H%nauthor %an <%ae>%ncommitter %cn <%ce>%n%B' HEAD >"$work/commit-messages"
  printf '%s\n' "$work/commit-messages" >>"$work/files"
fi

hosts=()
for name in "$(hostname 2>/dev/null || true)" "$(hostname -f 2>/dev/null || true)"; do
  if [[ ${#name} -ge 4 && "$name" =~ [A-Za-z] && "$name" != localhost* ]]; then hosts+=("$name"); fi
done

LEAK_GUARD_HOSTS="${hosts[*]:-}" node --input-type=module - "$work/files" <<'NODE'
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const DENIED_DOMAIN_HASHES = new Set([
  'b19511d5c8085aea2d88c7ec5ecea136e3a36a58c0798197344be1aeb1667617',
  '35793e066e341bfc2265c26fab0b0ba4dd06a4c03a2f30107fc3954bb9c3c742',
  'ed73cb5c8e0e77e93095d5ad55b7b9e532d0ae38f5ff1006978d56a26adcf41b',
  'a3696b766b156a99027112d823932e14ca8c4769ab92ddefe601298a2fbd05d0',
  '644f805d313b742f8236008f6db130778eb4b5216776d6ce39053818dae38c25',
  'd87cb0f56c8c217f06720b3a48ad4b94f5ae30471ac49d237e174478459ffd61',
  '3b2ddc6f174c6c4e3e163bbf556f5c7ad5077f3dc09ff48bb74a27062a40161d',
  ...(process.env.LEAK_GUARD_EXTRA_HASHES ?? '').split(/\s+/).filter(Boolean),
]);
const hosts = (process.env.LEAK_GUARD_HOSTS ?? '').split(' ').filter(Boolean).map((h) => h.toLowerCase());

const PATH = /(^|[^A-Za-z0-9_.~%+-])(\/(workplace|home|local\/home|tmp|private\/var|var\/folders|Users)\/|[A-Za-z]:\\Users\\)/;
const SECRETS = [
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['AWS access key', /\b(AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['GitHub token', /\b(gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})\b/],
  ['npm token', /\bnpm_[A-Za-z0-9]{36}\b/],
  ['Stripe key', /\b(sk|rk)_(live|test)_[A-Za-z0-9]{10,}|\bwhsec_[A-Za-z0-9]{10,}/],
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
];
const URL_PASSWORD = /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@'"]+:([^\s@'"]+)@/gi;
const PLACEHOLDER_PASSWORDS = new Set(['postgres', 'password', 'placeholder', 'pass', 'secret', '****', 'user']);
const PUBLIC_REGISTRY = /^(https:\/\/registry\.npmjs\.org\/|https:\/\/codeload\.github\.com\/|git\+ssh:\/\/git@github\.com\/|git\+https:\/\/github\.com\/|github:)/;
const HOSTNAME = /[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+/gi;

const seen = new Map();
function denied(token) {
  const labels = token.toLowerCase().split('.');
  for (let i = 0; i + 1 < labels.length; i++) {
    const suffix = labels.slice(i).join('.');
    let hit = seen.get(suffix);
    if (hit === undefined) {
      hit = DENIED_DOMAIN_HASHES.has(createHash('sha256').update(suffix).digest('hex'));
      seen.set(suffix, hit);
    }
    if (hit) return true;
  }
  return false;
}

const findings = [];
const files = readFileSync(process.argv[2], 'utf8').split('\n').filter(Boolean);
for (const file of files) {
  let buffer;
  try {
    buffer = readFileSync(file);
  } catch {
    continue;
  }
  if (buffer.includes(0)) continue;
  const label = file.endsWith('/commit-messages') ? 'commit history' : file;
  const lines = buffer.toString('utf8').split('\n');
  lines.forEach((line, index) => {
    const at = `${label}:${index + 1}`;
    if (PATH.test(line)) findings.push(`${at}: absolute machine path`);
    const lower = line.toLowerCase();
    for (const host of hosts) if (lower.includes(host)) findings.push(`${at}: this machine's hostname`);
    for (const token of line.match(HOSTNAME) ?? []) {
      if (denied(token)) findings.push(`${at}: denied internal domain`);
    }
    for (const [name, pattern] of SECRETS) if (pattern.test(line)) findings.push(`${at}: ${name}`);
    for (const match of line.matchAll(URL_PASSWORD)) {
      let password = match[1];
      try {
        password = decodeURIComponent(password);
      } catch {}
      if (!PLACEHOLDER_PASSWORDS.has(password) && !/^[<$%{]/.test(password)) {
        findings.push(`${at}: password in a URL`);
      }
    }
    if (/(^|\/)package-lock\.json$/.test(file)) {
      const resolved = line.match(/"resolved":\s*"([^"]+)"/);
      if (resolved && !PUBLIC_REGISTRY.test(resolved[1])) findings.push(`${at}: lockfile entry not from npmjs or GitHub`);
    }
    if (/(^|\/)\.npmrc$/.test(file) && /registry\s*=/.test(line) && !/registry\.npmjs\.org/.test(line)) {
      findings.push(`${at}: non-npmjs registry`);
    }
  });
}

if (findings.length > 0) {
  console.error(`leak guard: ${findings.length} finding(s)`);
  for (const finding of findings) console.error(`  ${finding}`);
  process.exit(1);
}
console.log(`leak guard: ${files.length} file(s) clean`);
NODE
