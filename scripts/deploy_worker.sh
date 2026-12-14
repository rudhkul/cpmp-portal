#!/usr/bin/env bash
# One-time production setup of the API worker. Run after `npx wrangler login`.
# Creates D1 + KV, loads schema and the student/faculty seed, sets secrets, deploys,
# and writes the worker URL into docs/config.js.
set -euo pipefail
export PATH="$HOME/opt/node-v22.12.0-linux-x64/bin:$PATH"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT/worker"
W="npx wrangler"

if grep -q REPLACE_WITH_D1_ID wrangler.toml; then
  ID=$($W d1 create cpmp-portal 2>&1 | grep -oE '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' | head -1)
  [ -n "$ID" ] || { echo "D1 create failed"; exit 1; }
  sed -i "s/REPLACE_WITH_D1_ID/$ID/" wrangler.toml
fi
if grep -q REPLACE_WITH_KV_ID wrangler.toml; then
  KV=$($W kv namespace create cpmp-files 2>&1 | grep -oE '[0-9a-f]{32}' | head -1)
  [ -n "$KV" ] || { echo "KV create failed"; exit 1; }
  sed -i "s/REPLACE_WITH_KV_ID/$KV/" wrangler.toml
fi

$W d1 execute cpmp-portal --remote --file schema.sql -y
$W d1 execute cpmp-portal --remote --file ../private/seed.sql -y

if [ ! -f "$ROOT/.admin_password" ]; then
  openssl rand -base64 12 | tr -d '/+=' > "$ROOT/.admin_password"
  chmod 600 "$ROOT/.admin_password"
  $W secret put SESSION_SECRET <<< "$(openssl rand -hex 32)" 2>/dev/null || true
fi
# Secrets need the worker to exist; deploy first, then (re)put them.
OUT=$($W deploy 2>&1); echo "$OUT" | tail -5
URL=$(echo "$OUT" | grep -oE 'https://cpmp-portal-api\.[a-z0-9-]+\.workers\.dev' | head -1)
for s in SESSION_SECRET PEPPER; do
  if ! $W secret list 2>/dev/null | grep -q "\"$s\""; then printf '%s' "$(openssl rand -hex 32)" | $W secret put $s; fi
done
printf '%s' "$(cat "$ROOT/.admin_password")" | $W secret put ADMIN_PASSWORD

[ -n "$URL" ] && sed -i "s#https://cpmp-portal-api\.[A-Za-z0-9.-]*workers\.dev#$URL#" "$ROOT/docs/config.js"
echo "API: $URL"
curl -s "$URL/api/health"; echo
echo "Coordinator password is in $ROOT/.admin_password"
