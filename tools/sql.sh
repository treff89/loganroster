#!/bin/sh
# Run SQL against the Supabase project via the Management API.  tools/sql.sh file.sql | tools/sql.sh -c "select 1"
set -e
. "$HOME/.config/loganroster/secrets.env"
if [ "$1" = "-c" ]; then Q="$2"; else Q="$(cat "$1")"; fi
python3 -c 'import json,sys; print(json.dumps({"query": sys.argv[1]}))' "$Q" > /tmp/claude-1000/sqlq.json
curl -sS -X POST "https://api.supabase.com/v1/projects/$PROJECT_REF/database/query" \
  -H "Authorization: Bearer $SUPABASE_ACCESS_TOKEN" -H "Content-Type: application/json" \
  --data-binary @/tmp/claude-1000/sqlq.json
echo
