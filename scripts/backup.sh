#!/usr/bin/env bash
# Back up the portal data: full D1 SQL dump + every uploaded PDF, then copy to Google Drive.
# Local: private/backups/<time>/   Drive: gdrive:cpmp_portal_backups/
set -euo pipefail
export PATH="$HOME/opt/node-v22.12.0-linux-x64/bin:$PATH"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
KV=57964659e24c45f7852c9255b0b9d31d
STAMP=$(date +%Y-%m-%d_%H%M)
OUT="$ROOT/private/backups/$STAMP"
FILES="$ROOT/private/backups/pdfs"
mkdir -p "$OUT" "$FILES"
cd "$ROOT/worker"

npx wrangler d1 export cpmp-portal --remote --output "$OUT/cpmp-portal.sql" >/dev/null 2>&1
grep -q "CREATE TABLE" "$OUT/cpmp-portal.sql"

# PDFs are never changed once written (a new upload gets a new key), so only new keys are fetched.
npx wrangler kv key list --namespace-id "$KV" --remote 2>/dev/null > "$OUT/pdf_keys.json"
python3 -c "import json,sys; [print(k['name']) for k in json.load(open(sys.argv[1]))]" "$OUT/pdf_keys.json" | while read -r key; do
  dest="$FILES/${key//\//_}"
  [ -s "$dest" ] || npx wrangler kv key get "$key" --namespace-id "$KV" --remote > "$dest" 2>/dev/null
done

rclone copy "$ROOT/private/backups" gdrive:cpmp_portal_backups --exclude "*.tmp" >/dev/null 2>&1 || echo "Drive copy failed (local backup kept)"
echo "$(date '+%F %T') backup ok: $OUT ($(ls "$FILES" | wc -l) PDFs)" | tee -a "$ROOT/private/backups/backup.log"
