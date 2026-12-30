#!/usr/bin/env bash
# Run the actual image entrypoints on an internal network with disposable stores.
set -Eeuo pipefail
sha="${1:?Expected the predeploy image SHA}"
[[ "$sha" =~ ^[a-f0-9]{40}$ ]]
network="$(docker network create --internal "launcher-ci-$(openssl rand -hex 12)")"
ids=()
cleanup() {
  for id in "${ids[@]}"; do docker rm -fv "$id" >/dev/null || true; done
  docker network rm "$network" >/dev/null
}
trap cleanup EXIT
start() {
  cid="$(docker run -d --network "$network" --network-alias "$1" "${@:2}")"
  ids+=("$cid")
}
wait_until() {
  for _ in {1..90}; do
    if "$@" >/dev/null 2>&1; then return; fi
    sleep 1
  done
  echo "Timed out waiting for $2" >&2
  return 1
}

for key in POSTGRES_PASSWORD ADMIN_PASSWORD ADMIN_SESSION_SECRET SECRET_KEY BACKEND_API_KEY \
           SUBSCRIPTION_INTERNAL_KEY SUBSCRIPTION_ADMIN_KEY SUBSCRIPTION_PASSWORD_ENCRYPTION_KEY; do
  printf -v "$key" '%s' "$(openssl rand -hex 32)"
  export "$key"
done
export DATABASE_URL="postgresql+asyncpg://postgres:$POSTGRES_PASSWORD@postgres:5432/launcher_ci"
start postgres --tmpfs /var/lib/postgresql/data -e POSTGRES_PASSWORD -e POSTGRES_DB=launcher_ci postgres:16-alpine
wait_until docker exec "$cid" pg_isready -h 127.0.0.1 -U postgres -d launcher_ci
start redis --tmpfs /data redis:7-alpine
start backend -e ENVIRONMENT=production -e DATABASE_URL -e REDIS_URL=redis://redis:6379/0 \
  -e ADMIN_PASSWORD -e ADMIN_SESSION_SECRET -e SECRET_KEY -e BACKEND_API_KEY \
  -e SUBSCRIPTION_INTERNAL_KEY -e SUBSCRIPTION_ADMIN_KEY -e SUBSCRIPTION_PASSWORD_ENCRYPTION_KEY \
  -e REQUIRE_SUBSCRIPTION_INTERNAL_KEY=true -e REQUIRE_SUBSCRIPTION_ADMIN_KEY=true \
  -e TG_AUTOSTART=false -e TG_DATASET_IMPORT_ENABLED=false -e TG_DATASET_SYNC_ENABLED=false \
  -e TG_PUBLIC_WEB_ENABLED=false -e TG_PUBLIC_WEB_REFRESH_ENABLED=false \
  "potapoff-backend-predeploy:$sha"
wait_until docker exec "$cid" curl -fsS --max-time 7 http://127.0.0.1:8000/ready
start frontend -e BACKEND_URL=http://backend:8000 -e SUBSCRIPTION_INTERNAL_KEY \
  "potapoff-frontend-predeploy:$sha"
wait_until docker exec "$cid" node -e 'fetch("http://127.0.0.1:3000/api/build-info").then(r=>process.exit(r.ok ? 0 : 1))'
docker exec -i "$cid" node --input-type=module - "predeploy-$sha" <<'JS'
import assert from "node:assert/strict";
const read = async (path) => {
  const r = await fetch("http://127.0.0.1:3000" + path, {
    redirect: "error", signal: AbortSignal.timeout(10000),
  });
  assert.equal(r.status, 200, path);
  return r;
};
const build = await (await read("/api/build-info")).json();
assert.equal(build.buildSha, process.argv[2]);
assert.equal(build.app, "potapoff");
for (const path of ["/", "/miniapp"]) {
  assert.match(await (await read(path)).text(), /<html[\s>]/i);
}
const config = await (await read("/api/miniapp/config")).json();
assert.equal(typeof config.freeDemoEnabled, "boolean");
assert.ok(Number.isInteger(config.demoDays));
assert.equal(typeof config.recipientConfigured, "boolean");
assert.equal("solana_recipient_wallet" in config, false);
console.log("Verified production Launcher pages, build SHA and Mini App configuration via backend");
JS
