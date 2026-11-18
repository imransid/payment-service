#!/usr/bin/env bash
# The quality gate every build phase must pass. Stops at the first failure.
# Run with Node 24 active (nvm use), Docker Postgres up (docker compose up -d) and .env filled in.
#
#   npm run gate
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p reports

step() { printf '\n=== %s\n' "$1"; }
env_value() { node -e "try { process.loadEnvFile('.env') } catch {} process.stdout.write(process.env['$1'] ?? '')"; }

step "1. typecheck"
npm run -s typecheck

step "2. lint"
npm run -s lint

step "3. unit tests"
npm test --silent

step "4. e2e tests (on the _test database)"
npm run -s test:e2e

step "6. build and docs export"
npm run -s docs:export

step "5. Postman collection against the running app (dev database)"
PORT="$(env_value PORT)"
PORT="${PORT:-8086}"
if curl -sf -o /dev/null "http://localhost:${PORT}/health"; then
  echo "Port ${PORT} is already serving. Stop the other app first." >&2
  exit 1
fi
node dist/main.js > reports/gate-app.log 2>&1 &
APP_PID=$!
trap 'kill "$APP_PID" 2>/dev/null || true' EXIT
for _ in $(seq 1 60); do
  curl -sf -o /dev/null "http://localhost:${PORT}/health/ready" && break
  sleep 0.5
done
npx newman run postman/payment-service.postman_collection.json \
  -e postman/local.postman_environment.json \
  --env-var "baseUrl=http://localhost:${PORT}" \
  --env-var "adminKey=$(env_value ADMIN_KEY)" \
  --env-var "kashierPaymentApiKey=$(env_value KASHIER_TEST_API_KEY)" \
  --env-var "kashierSecretKey=$(env_value KASHIER_TEST_SECRET_KEY)" \
  --env-var "kashierMerchantId=$(env_value KASHIER_TEST_MERCHANT_ID)" \
  --env-var "telrStoreId=$(env_value TELR_TEST_STORE_ID)" \
  --env-var "telrAuthKey=$(env_value TELR_TEST_AUTH_KEY)" \
  --env-var "telrAdviceSecret=$(env_value TELR_TEST_ADVICE_SECRET)" \
  -r cli,junit --reporter-junit-export reports/postman-junit.xml
kill "$APP_PID" 2>/dev/null || true

step "7. no em or en dashes in project files"
if LC_ALL=C grep -rlE $'\xe2\x80[\x93\x94]' \
  --exclude-dir=node_modules --exclude-dir=.git --exclude-dir=dist \
  --exclude-dir=generated --exclude-dir=reports --exclude=package-lock.json . ; then
  echo "Found em or en dashes in the files above." >&2
  exit 1
fi

step "Gate passed"
