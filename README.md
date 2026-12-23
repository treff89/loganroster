# Logan Hospital Orthopaedics on-call roster

On-call roster for registrars and PHOs: leave booking, automatic fair allocation, swaps, and
e-mailed PDF / text / Excel rosters. Served by GitHub Pages; data, sign-in and e-mail run on
Supabase.

- Site: https://treff89.github.io/loganroster/
- `js/lib/` shared code (browser, Node tests, Supabase edge functions): dates, rules,
  allocation engine (`engine.js`), independent hard-rule checker (`verify.js`), tally, exports.
- `js/views/` pages. `supabase/migrations/` database, security and server logic.
  `supabase/functions/` edge functions: `mfa` (e-mailed sign-in codes), `mailer` (notifications,
  PDF attachments, YES/NO replies to swaps), `admin` (invitations), `ics` (calendar feeds).

## Tests

    npm test                  # engine: random departments, determinism, fairness, checker
    node tools/e2e-auth.mjs   # live 2FA path (test accounts only)

## Deploy

    tools/sql.sh supabase/migrations/NNN.sql
    tools/deploy-functions.sh [--secrets] [function...]

Secrets live outside the repo in `~/.config/loganroster/secrets.env`.

## Licence

[GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0). Bundled libraries in `js/vendor/` (pdf-lib, supabase-js) keep their own licences (MIT).
