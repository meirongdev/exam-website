#!/usr/bin/env bash
# Smoke test of a built image against a real PostgreSQL. Run by CI for every architecture
# and usable locally:  scripts/smoke-image.sh exam-website:local
#
# It checks what the cluster relies on: startup as a non-root user on a read-only filesystem
# against a database that already has its schema (the image does not create tables: in production
# the database is initialised before the deploy), the probes, the login gate on assets, and that
# losing and regaining the database neither kills the process nor needs a restart.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"

image="${1:?usage: $0 <image>}"
id="$$"
net="exam-smoke-$id"
pg="exam-smoke-pg-$id"
app="exam-smoke-app-$id"

cleanup() {
  if [ "${SMOKE_KEEP:-}" != 1 ]; then
    docker rm -f "$app" "$pg" >/dev/null 2>&1 || true
    docker network rm "$net" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

fail() { echo "FAIL: $*" >&2; echo "--- app log" >&2; docker logs "$app" 2>&1 | tail -40 >&2 || true; exit 1; }
code() { curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$@" || true; }
expect() { # expect <status> <description> <curl args...>
  local want="$1" what="$2"; shift 2
  local got; got="$(code "$@")"
  [ "$got" = "$want" ] || fail "$what: expected HTTP $want, got $got"
  echo "ok   $what ($got)"
}
wait_for() { # wait_for <seconds> <description> <command...>
  local n="$1" what="$2"; shift 2
  for _ in $(seq 1 "$n"); do "$@" >/dev/null 2>&1 && return 0; sleep 1; done
  fail "timed out waiting for $what"
}

docker network create "$net" >/dev/null
docker run -d --name "$pg" --network "$net" -e POSTGRES_PASSWORD=smoke -e POSTGRES_DB=exam postgres:17-alpine >/dev/null
wait_for 60 "postgres" docker exec "$pg" pg_isready -U postgres -d exam
# pg_isready answers during the init phase too; the real server restarts once before it is final.
sleep 3
wait_for 60 "postgres (after init)" docker exec "$pg" pg_isready -U postgres -d exam
db_url="postgres://postgres:smoke@$pg:5432/exam"

echo "== schema (applied from outside the image, like the pre-deploy step)"
for f in "$root"/drizzle/*.sql; do
  docker exec -i "$pg" psql -U postgres -d exam -v ON_ERROR_STOP=1 -q < "$f" >/dev/null || fail "applying $(basename "$f")"
done
tables="$(docker exec "$pg" psql -U postgres -d exam -Atc "select count(*) from information_schema.tables where table_schema='public' and table_name in ('tests','papers','items','students','attempts','responses')")"
[ "$tables" = 6 ] || fail "expected the 6 application tables, found $tables"
echo "ok   schema present"

echo "== start (non-root, read-only filesystem, no capabilities)"
docker run -d --name "$app" --network "$net" -p 127.0.0.1::3000 \
  --read-only --tmpfs /tmp --tmpfs /app/.next/cache --cap-drop ALL --security-opt no-new-privileges \
  -e DATABASE_URL="$db_url" -e ADMIN_PASSWORD=smoke-admin -e AUTH_SECRET="$(head -c 48 /dev/urandom | base64)" \
  "$image" >/dev/null
port="$(docker port "$app" 3000/tcp | head -1 | sed 's/.*://')"
base="http://127.0.0.1:$port"
wait_for 60 "the app to become ready" curl -fsS "$base/api/health"
[ "$(docker exec "$app" id -u)" != 0 ] || fail "the container runs as root"

echo "== probes and gates"
expect 200 "readiness /api/health" "$base/api/health"
expect 200 "liveness /api/health/live" "$base/api/health/live"
expect 200 "student login page" "$base/login"
expect 401 "assets need a login" "$base/api/assets/tests/x/crops/a.png"
expect 307 "student pages redirect to login" "$base/"
expect 307 "admin pages redirect to admin login" "$base/admin"
curl -fsS "$base/api/health" | grep -q '"ok"' || fail "readiness body"

echo "== the database goes away and comes back"
docker stop "$pg" >/dev/null
wait_for 30 "readiness to report 503 without a database" test "$(code "$base/api/health")" = 503
expect 200 "liveness stays up without a database" "$base/api/health/live"
docker start "$pg" >/dev/null
wait_for 60 "postgres to come back" docker exec "$pg" pg_isready -U postgres -d exam
wait_for 60 "readiness to recover on its own" test "$(code "$base/api/health")" = 200
[ "$(docker inspect -f '{{.RestartCount}} {{.State.Running}}' "$app")" = "0 true" ] || fail "the app restarted or died"
echo "ok   survived a database outage without a restart"

echo "SMOKE OK ($image)"
