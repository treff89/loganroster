#!/bin/sh
# Copies the shared JS libraries into the functions folder, sets secrets, deploys all functions.
set -e
cd "$(dirname "$0")/.."
. "$HOME/.config/loganroster/secrets.env"
export SUPABASE_ACCESS_TOKEN
rm -rf supabase/functions/_shared/lib && mkdir -p supabase/functions/_shared/lib
cp js/lib/dates.js js/lib/rules.js js/lib/engine.js js/lib/tally.js js/lib/roster-data.js js/lib/export-pdf.js js/lib/export-txt.js supabase/functions/_shared/lib/
if [ "$1" = "--secrets" ]; then
  supabase secrets set --yes --project-ref "$PROJECT_REF" GMAIL_USER="$GMAIL_USER" GMAIL_APP_PASSWORD="$GMAIL_APP_PASSWORD" \
    CRON_SECRET="$CRON_SECRET" SITE_URL="https://treff89.github.io/loganroster/"
  shift
fi
for f in ${@:-mfa mailer admin ics}; do
  supabase functions deploy "$f" --yes --project-ref "$PROJECT_REF" --use-api --no-verify-jwt
done
