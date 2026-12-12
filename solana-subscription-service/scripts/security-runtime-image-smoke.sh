#!/usr/bin/env bash
# Run locally or from Security Gates. Never starts a real bot or contacts a provider.
set -euo pipefail
app="${1:?usage: bash scripts/security-runtime-image-smoke.sh bot|web image-tag}"
image="${2:?image tag required}"
case "$app" in bot|web) ;; *) echo "Unsupported app: $app" >&2; exit 2 ;; esac

cd "$(dirname "${BASH_SOURCE[0]}")/.."
docker build --pull -f "apps/$app/Dockerfile" -t "$image" .
test "$(docker image inspect "$image" --format '{{.Config.User}}')" = node
test "$(docker run --rm --network none --entrypoint id "$image" -u)" != 0
docker run --rm --network none --entrypoint sh "$image" -ec '
  test ! -d /usr/local/lib/node_modules/npm
  test ! -e /usr/local/bin/npm
  test ! -e /usr/local/bin/npx
  test ! -d /app/node_modules/vitest
  test ! -d /app/node_modules/tinypool
'
docker run --rm --network none --entrypoint node "$image" -e   "import('@solsub/shared').then(({ addBillingPeriod }) => { if (typeof addBillingPeriod !== 'function') process.exit(1); })"

case "$app" in
  bot)
    docker run --rm --network none --entrypoint sh "$image" -ec 'test -s /app/apps/bot/dist/index.js'
    docker run --rm --network none --entrypoint node "$image" --check apps/bot/dist/index.js
    docker run --rm --network none --entrypoint node "$image" -e       'const { PrismaClient } = require("@prisma/client"); const client = new PrismaClient(); client.$disconnect().catch(() => process.exit(1));'
    ;;
  web)
    docker run --rm --network none --entrypoint sh "$image" -ec 'test -s /app/apps/web/.next/BUILD_ID'
    docker run --rm --network none --entrypoint node "$image" -e       'require.resolve("next/dist/bin/next"); require.resolve("react"); require.resolve("react-dom");'
    ;;
esac
echo "SECURITY_RUNTIME_IMAGE_SMOKE_OK app=$app"
