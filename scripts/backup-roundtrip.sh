#!/bin/bash
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"

PREFIX=dt-backup-proof-
NET=${PREFIX}net
IMG=${PREFIX}backup
PG_A=${PREFIX}pg-a
PG_B=${PREFIX}pg-b
DAEMON=${PREFIX}daemon
HOLD=${PREFIX}hold
VOL_KEYS=${PREFIX}keys
VOL_BACKUPS=${PREFIX}backups
VOL_KEYS_FORCE=${PREFIX}keys-force
VOL_OFF_KEYS=${PREFIX}off-keys
VOL_OFF_BACKUPS=${PREFIX}off-backups
TOKEN=proof-trigger-token
URL_A="postgres://proof:proof@${PG_A}:5432/proof"
URL_B="postgres://proof:proof@${PG_B}:5432/proof"
TMP=

cleanup_docker() {
  docker ps -aq --filter "name=${PREFIX}" | xargs -r docker rm -f >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
  docker volume ls -q --filter "name=${PREFIX}" | xargs -r docker volume rm >/dev/null 2>&1 || true
}

on_exit() {
  status=$?
  if [ "$status" -ne 0 ]; then
    echo "backup roundtrip failed" >&2
    docker logs "$DAEMON" >&2 2>/dev/null || true
  fi
  cleanup_docker
  if [ -n "$TMP" ]; then
    rm -rf "$TMP"
  fi
  exit "$status"
}

if ! command -v docker >/dev/null 2>&1; then
  echo "docker is missing" >&2
  exit 1
fi
if ! docker info >/dev/null 2>&1; then
  echo "docker daemon is not available" >&2
  exit 1
fi

trap on_exit EXIT
cleanup_docker
TMP=$(mktemp -d)

wait_pg() {
  name=$1
  i=0
  while [ "$i" -lt 60 ]; do
    if docker logs "$name" 2>&1 | grep -q 'PostgreSQL init process complete; ready for start up.'; then
      if docker exec "$name" psql -U proof -d postgres -v ON_ERROR_STOP=1 -tAc 'SELECT 1' >/dev/null 2>&1; then
        exists=$(docker exec "$name" psql -U proof -d postgres -v ON_ERROR_STOP=1 -tAc "SELECT 1 FROM pg_database WHERE datname = 'proof'" 2>/dev/null | tr -d '[:space:]' || true)
        if [ "$exists" != "1" ]; then
          docker exec "$name" psql -U proof -d postgres -v ON_ERROR_STOP=1 -c 'CREATE DATABASE proof OWNER proof' >/dev/null 2>&1 || true
        fi
        if docker exec "$name" psql -U proof -d proof -v ON_ERROR_STOP=1 -tAc 'SELECT 1' >/dev/null 2>&1; then
          return 0
        fi
      fi
    fi
    i=$((i + 1))
    sleep 1
  done
  echo "postgres $name did not become ready" >&2
  docker logs "$name" >&2 || true
  exit 1
}

psql_scalar() {
  docker exec "$1" psql -U proof -d proof -v ON_ERROR_STOP=1 -tAc "$2" | tr -d '[:space:]'
}

expect_fail() {
  if "$@" >"$TMP/expect.out" 2>"$TMP/expect.err"; then
    echo "expected a non-zero exit" >&2
    exit 1
  fi
}

expect_http() {
  file=$1
  code=$2
  line=$(head -n 1 "$file" | tr -d '\r')
  case $line in
    "HTTP/1.0 ${code}"*) ;;
    *)
      echo "expected HTTP ${code}, got: ${line}" >&2
      cat "$file" >&2
      exit 1
      ;;
  esac
}

echo "build image"
docker build -t "$IMG" "$ROOT/supabase/backup" >/dev/null

echo "1 scratch postgres A and storage"
docker network create "$NET" >/dev/null
docker run -d --name "$PG_A" --network "$NET" \
  -e POSTGRES_PASSWORD=proof \
  -e POSTGRES_USER=proof \
  -e POSTGRES_DB=proof \
  postgres:15-alpine >/dev/null
wait_pg "$PG_A"
mkdir -p "$TMP/storage/sub"
printf 'alpha' > "$TMP/storage/sub/a.txt"
printf 'beta file' > "$TMP/storage/my file.txt"

echo "2 apply migration"
docker exec -i "$PG_A" psql -U proof -d proof -v ON_ERROR_STOP=1 \
  < "$ROOT/supabase/migrations/20261202190000_create_backup_runs.sql" >/dev/null
[ "$(psql_scalar "$PG_A" "SELECT relrowsecurity FROM pg_class WHERE relname = 'backup_runs'")" = "t" ]
[ "$(psql_scalar "$PG_A" "SELECT count(*) FROM pg_policies WHERE tablename = 'backup_runs'")" = "0" ]
if docker exec "$PG_A" psql -U proof -d proof -v ON_ERROR_STOP=1 -c \
  "INSERT INTO public.backup_runs (started_at, finished_at, status) VALUES (now(), now(), 'success');" \
  >/dev/null 2>&1; then
  echo "illegal success row was accepted" >&2
  exit 1
fi

echo "3 probe rows"
docker exec -i "$PG_A" psql -U proof -d proof -v ON_ERROR_STOP=1 >/dev/null <<'SQL'
CREATE TABLE public.backup_probe (
  id int PRIMARY KEY,
  note text
);
INSERT INTO public.backup_probe (id, note) VALUES
  (1, 'one'),
  (2, 'two'),
  (3, 'three');
SQL

echo "4 init-keys"
docker run --rm -e BACKUP_UI=selfhosted -v "$VOL_KEYS":/keys "$IMG" init-keys \
  > "$TMP/identity.txt" 2>"$TMP/init.err"
chmod 0600 "$TMP/identity.txt"
[ "$(stat -c %a "$TMP/identity.txt")" = "600" ]
[ "$(grep -c -F 'AGE-SECRET-KEY' "$TMP/identity.txt")" = "1" ]
if grep -F 'AGE-SECRET-KEY' "$TMP/init.err" >/dev/null; then
  echo "identity was written to stderr" >&2
  exit 1
fi
grep -F 'a lost private key makes archives encrypted to this public key unrecoverable' "$TMP/init.err" >/dev/null
set +e
leak_out=$(docker run --rm --entrypoint grep \
  -v "$VOL_KEYS":/keys:ro \
  -v "$VOL_BACKUPS":/backups:ro \
  "$IMG" -R -F -a AGE-SECRET-KEY /keys /backups 2>&1)
leak_rc=$?
set -e
if [ "$leak_rc" -eq 0 ] || printf '%s' "$leak_out" | grep -q 'AGE-SECRET-KEY'; then
  echo "identity leaked onto a volume" >&2
  exit 1
fi
if [ "$leak_rc" -gt 1 ]; then
  echo "volume grep failed" >&2
  exit 1
fi
[ "$(docker run --rm --entrypoint stat -v "$VOL_KEYS":/keys:ro "$IMG" -c %a /keys)" = "700" ]
[ "$(docker run --rm --entrypoint stat -v "$VOL_KEYS":/keys:ro "$IMG" -c %a /keys/recipient.pub)" = "644" ]

echo "5 refuse overwrite, then --force on a separate volume"
docker run --rm -e BACKUP_UI=selfhosted -v "$VOL_KEYS_FORCE":/keys "$IMG" init-keys \
  > "$TMP/force-first.txt" 2>"$TMP/force-first.err"
chmod 0600 "$TMP/force-first.txt"
docker run --rm --entrypoint cat -v "$VOL_KEYS_FORCE":/keys:ro "$IMG" /keys/recipient.pub > "$TMP/pub1"
expect_fail docker run --rm -e BACKUP_UI=selfhosted -v "$VOL_KEYS_FORCE":/keys "$IMG" init-keys \
  > "$TMP/second.out" 2>"$TMP/second.err"
[ ! -s "$TMP/second.out" ]
docker run --rm --entrypoint cat -v "$VOL_KEYS_FORCE":/keys:ro "$IMG" /keys/recipient.pub > "$TMP/pub2"
cmp -s "$TMP/pub1" "$TMP/pub2"
docker run --rm -e BACKUP_UI=selfhosted -v "$VOL_KEYS_FORCE":/keys "$IMG" init-keys --force \
  > "$TMP/force.out" 2>"$TMP/force.err"
chmod 0600 "$TMP/force.out"
[ "$(grep -c -F 'AGE-SECRET-KEY' "$TMP/force.out")" = "1" ]
if grep -F 'AGE-SECRET-KEY' "$TMP/force.err" >/dev/null; then
  echo "--force wrote the identity to stderr" >&2
  exit 1
fi
grep -F 'archives encrypted to the previous public key do not open with the new private key' "$TMP/force.err" >/dev/null
docker run --rm --entrypoint cat -v "$VOL_KEYS_FORCE":/keys:ro "$IMG" /keys/recipient.pub > "$TMP/pub3"
if cmp -s "$TMP/pub1" "$TMP/pub3"; then
  echo "--force left the public key unchanged" >&2
  exit 1
fi

run_job() {
  docker run --rm --network "$NET" \
    -e BACKUP_UI=selfhosted \
    -e DATABASE_URL="$URL_A" \
    -e BACKUP_KEEP="$1" \
    -v "$VOL_KEYS":/keys \
    -v "$VOL_BACKUPS":/backups \
    -v "$TMP/storage":/storage:ro \
    "$IMG" run
}

echo "6 backup run"
run_job 14
archive_name=$(docker run --rm --entrypoint sh -v "$VOL_BACKUPS":/backups:ro "$IMG" -c '
  set -eu
  mode=$(stat -c %a /backups)
  [ "$mode" = 700 ]
  set -- /backups/backup-*.age
  [ "$#" -eq 1 ]
  [ -f "$1" ]
  [ "$(stat -c %a "$1")" = 600 ]
  if find /backups -maxdepth 1 -name ".partial-*" | grep -q .; then
    echo "partial archive left behind" >&2
    exit 1
  fi
  basename "$1"
')
row=$(docker exec "$PG_A" psql -U proof -d proof -v ON_ERROR_STOP=1 -tA -c \
  "SELECT (SELECT count(*) FROM public.backup_runs WHERE status = 'success')::text || ' ' || bytes::text || ' ' || archive_name FROM public.backup_runs WHERE status = 'success'")
success_count=${row%% *}
rest=${row#* }
row_bytes=${rest%% *}
row_name=${rest#* }
[ "$success_count" = "1" ]
[ "$(psql_scalar "$PG_A" "SELECT count(*) FROM public.backup_runs WHERE status = 'failure'")" = "0" ]
file_bytes=$(docker run --rm --entrypoint stat -v "$VOL_BACKUPS":/backups:ro "$IMG" -c %s "/backups/$archive_name")
[ "$row_bytes" = "$file_bytes" ]
[ "$row_name" = "$archive_name" ]
[ "$(psql_scalar "$PG_A" "SELECT error IS NULL FROM public.backup_runs WHERE status = 'success'")" = "t" ]

echo "7 record storage checksums and probe notes"
(
  cd "$TMP/storage"
  find . -type f -print | sed 's|^\./||' | sort | while IFS= read -r path; do
    sha256sum "$path"
  done
) > "$TMP/sums.txt"
docker exec "$PG_A" psql -U proof -d proof -v ON_ERROR_STOP=1 -tA -c \
  "SELECT note FROM public.backup_probe ORDER BY id" > "$TMP/notes.txt"
probe_count=$(psql_scalar "$PG_A" "SELECT count(*) FROM public.backup_probe")
[ "$probe_count" = "3" ]

echo "8 mutate scratch A"
docker exec "$PG_A" psql -U proof -d proof -v ON_ERROR_STOP=1 -c \
  "DELETE FROM public.backup_probe WHERE id = 2" >/dev/null
printf 'changed' > "$TMP/storage/sub/a.txt"
[ "$(psql_scalar "$PG_A" "SELECT count(*) FROM public.backup_probe")" = "2" ]

echo "9 restore onto scratch B"
docker run -d --name "$PG_B" --network "$NET" \
  -e POSTGRES_PASSWORD=proof \
  -e POSTGRES_USER=proof \
  -e POSTGRES_DB=proof \
  postgres:15-alpine >/dev/null
wait_pg "$PG_B"
mkdir -p "$TMP/storage-b"
printf 'stale' > "$TMP/storage-b/leftover.txt"
docker run --rm --network "$NET" \
  -e BACKUP_UI=selfhosted \
  -v "$VOL_BACKUPS":/backups:ro \
  -v "$TMP/identity.txt":/run/identity:ro \
  -v "$TMP/storage-b":/restore-storage \
  "$IMG" restore \
  --archive "/backups/$archive_name" \
  --database-url "$URL_B" \
  --storage-dir /restore-storage \
  --identity /run/identity
[ "$(psql_scalar "$PG_B" "SELECT count(*) FROM public.backup_probe")" = "3" ]
docker exec "$PG_B" psql -U proof -d proof -v ON_ERROR_STOP=1 -tA -c \
  "SELECT note FROM public.backup_probe ORDER BY id" > "$TMP/notes-b.txt"
cmp -s "$TMP/notes.txt" "$TMP/notes-b.txt"
(
  cd "$TMP/storage-b"
  sha256sum -c "$TMP/sums.txt" >/dev/null
)
if [ -e "$TMP/storage-b/leftover.txt" ]; then
  echo "restore left a file that was not in the archive" >&2
  exit 1
fi
[ "$(psql_scalar "$PG_A" "SELECT count(*) FROM public.backup_probe")" = "2" ]
[ "$(cat "$TMP/storage/sub/a.txt")" = "changed" ]

echo "10 pg_restore accepts the archive dump"
docker run --rm --entrypoint sh \
  -v "$VOL_BACKUPS":/backups:ro \
  -v "$TMP/identity.txt":/run/identity:ro \
  "$IMG" -c "
    set -eu
    stage=\$(mktemp -d)
    chmod 0700 \"\$stage\"
    age -d -i /run/identity -o \"\$stage/archive.tar\" \"/backups/$archive_name\"
    tar -C \"\$stage\" -xf \"\$stage/archive.tar\"
    pg_restore --list \"\$stage/db.dump\" >/dev/null
    find \"\$stage\" -type f -exec shred -u {} \\;
    rm -rf \"\$stage\"
  "

echo "11 retention keeps two archives"
sleep 2
run_job 2
sleep 2
run_job 2
kept=$(docker run --rm --entrypoint sh -v "$VOL_BACKUPS":/backups:ro "$IMG" -c 'ls -1 /backups/backup-*.age')
kept_count=$(printf '%s\n' "$kept" | grep -c .)
[ "$kept_count" = "2" ]
if printf '%s\n' "$kept" | grep -q "/backups/$archive_name"; then
  echo "oldest archive was kept" >&2
  exit 1
fi

echo "12 gate"
expect_fail docker run --rm -e BACKUP_UI=hosted \
  -v "$VOL_OFF_KEYS":/keys -v "$VOL_OFF_BACKUPS":/backups "$IMG" run
expect_fail docker run --rm -e BACKUP_UI=hosted \
  -v "$VOL_OFF_KEYS":/keys -v "$VOL_OFF_BACKUPS":/backups "$IMG" init-keys
expect_fail docker run --rm \
  -v "$VOL_OFF_KEYS":/keys -v "$VOL_OFF_BACKUPS":/backups "$IMG" run
expect_fail docker run --rm \
  -v "$VOL_OFF_KEYS":/keys -v "$VOL_OFF_BACKUPS":/backups "$IMG" init-keys
docker run --rm --entrypoint sh \
  -v "$VOL_OFF_KEYS":/keys:ro \
  -v "$VOL_OFF_BACKUPS":/backups:ro \
  "$IMG" -c '
    if [ -e /keys/recipient.pub ]; then
      echo "recipient.pub was created while backups were off" >&2
      exit 1
    fi
    if find /backups -name "backup-*.age" | grep -q .; then
      echo "an archive was created while backups were off" >&2
      exit 1
    fi
  '
set +e
timeout 20 docker run --rm -e BACKUP_UI=hosted "$IMG" daemon \
  > "$TMP/daemon-off.out" 2>"$TMP/daemon-off.err"
off_rc=$?
set -e
[ "$off_rc" -eq 0 ]
[ ! -s "$TMP/daemon-off.out" ]
[ "$(grep -c . "$TMP/daemon-off.err")" = "1" ]

echo "13 daemon, next-run, and POST /run"
HOUR=$(date -u -d '+3 hours' +%H)
docker run -d --name "$DAEMON" --network "$NET" \
  -e BACKUP_UI=selfhosted \
  -e BACKUP_TRIGGER_TOKEN="$TOKEN" \
  -e BACKUP_HOUR_UTC="$HOUR" \
  -e BACKUP_MINUTE_UTC=15 \
  -e DATABASE_URL="$URL_A" \
  -e BACKUP_KEEP=14 \
  -v "$VOL_KEYS":/keys \
  -v "$VOL_BACKUPS":/backups \
  -v "$TMP/storage":/storage:ro \
  "$IMG" daemon >/dev/null
next=$(docker exec "$DAEMON" /usr/local/bin/backup next-run)
next_s=$(date -u -d "$next" +%s)
now_s=$(date -u +%s)
[ "$next_s" -gt "$now_s" ]
[ $((next_s - now_s)) -le 86400 ]

http_req() {
  method=$1
  path=$2
  version=$3
  token=$4
  dest=$5
  i=0
  while [ "$i" -lt 30 ]; do
    set +e
    printf '%s %s %s\r\nHost: backup\r\nAuthorization: Bearer %s\r\nContent-Length: 0\r\nConnection: close\r\n\r\n' \
      "$method" "$path" "$version" "$token" \
      | docker run --rm -i --network "$NET" --entrypoint socat "$IMG" - "TCP:${DAEMON}:8079,connect-timeout=2" >"$dest"
    rc=$?
    set -e
    if [ "$rc" -eq 0 ] && grep -q '^HTTP/' "$dest"; then
      return 0
    fi
    i=$((i + 1))
    sleep 0.5
  done
  echo "no HTTP response" >&2
  docker logs "$DAEMON" >&2 || true
  return 1
}

sleep 2
before=$(psql_scalar "$PG_A" "SELECT count(*) FROM public.backup_runs WHERE status = 'success'")
http_req POST /run HTTP/1.1 "$TOKEN" "$TMP/post.out"
expect_http "$TMP/post.out" 200
got=$(python3 - "$TMP/post.out" <<'PY'
import json, sys
raw = open(sys.argv[1], "rb").read().decode()
body = raw.split("\r\n\r\n", 1)[1]
doc = json.loads(body)
if doc.get("status") != "success":
    raise SystemExit(doc)
if not str(doc.get("id", "")).isdigit():
    raise SystemExit(doc)
if not str(doc.get("bytes", "")).isdigit():
    raise SystemExit(doc)
print(f"{doc['id']} {doc['archive_name']} {doc['bytes']}")
PY
)
after=$(psql_scalar "$PG_A" "SELECT count(*) FROM public.backup_runs WHERE status = 'success'")
[ "$after" = "$((before + 1))" ]
latest=$(docker exec "$PG_A" psql -U proof -d proof -v ON_ERROR_STOP=1 -tA -c \
  "SELECT id::text || ' ' || archive_name || ' ' || bytes::text FROM public.backup_runs WHERE status = 'success' ORDER BY id DESC LIMIT 1")
[ "$got" = "$latest" ]

before_bad=$(psql_scalar "$PG_A" "SELECT count(*) FROM public.backup_runs")
http_req POST /run HTTP/1.0 wrong-token "$TMP/bad.out"
expect_http "$TMP/bad.out" 401
[ "$(psql_scalar "$PG_A" "SELECT count(*) FROM public.backup_runs")" = "$before_bad" ]

printf 'POST /run HTTP/1.1\r\nHost: backup\r\nAuthorization: Bearer nope\r\nContent-Length: 0\r\n\r\n' \
  | docker run --rm -i -e BACKUP_UI=selfhosted -e BACKUP_TRIGGER_TOKEN= "$IMG" http > "$TMP/empty-token.out"
expect_http "$TMP/empty-token.out" 401

http_req GET /run HTTP/1.1 "$TOKEN" "$TMP/get.out"
expect_http "$TMP/get.out" 405
http_req POST /other HTTP/1.1 "$TOKEN" "$TMP/miss.out"
expect_http "$TMP/miss.out" 404
[ "$(psql_scalar "$PG_A" "SELECT count(*) FROM public.backup_runs")" = "$before_bad" ]

docker run -d --name "$HOLD" --entrypoint sh \
  -v "$VOL_BACKUPS":/backups \
  "$IMG" -c 'exec 9>/backups/.lock; flock 9; sleep 120' >/dev/null
i=0
while [ "$i" -lt 20 ]; do
  set +e
  docker run --rm --entrypoint sh -v "$VOL_BACKUPS":/backups "$IMG" -c \
    'exec 9>/backups/.lock; flock -n 9' >/dev/null 2>&1
  held=$?
  set -e
  if [ "$held" -ne 0 ]; then
    break
  fi
  i=$((i + 1))
  sleep 0.2
done
if [ "$i" -eq 20 ]; then
  echo "lock was not held" >&2
  exit 1
fi
before_lock=$(psql_scalar "$PG_A" "SELECT count(*) FROM public.backup_runs")
http_req POST /run HTTP/1.1 "$TOKEN" "$TMP/lock.out"
expect_http "$TMP/lock.out" 409
[ "$(psql_scalar "$PG_A" "SELECT count(*) FROM public.backup_runs")" = "$before_lock" ]
docker rm -f "$HOLD" >/dev/null

echo "14 compose config"
cat > "$TMP/compose.env" <<'EOF'
DEPLOY_ENV=proof
ENV=proof
DATABASE_URL=postgres://proof:proof@db:5432/proof
PUBLIC_SUPABASE_URL=http://example.invalid
PUBLIC_SUPABASE_ANON_KEY=dummy
SUPABASE_SERVICE_ROLE_KEY=dummy
POSTGRES_PASSWORD=dummy
JWT_SECRET=dummyjwtsecretvalue
PG_META_CRYPTO_KEY=dummy
DASHBOARD_PASSWORD=dummy
ORIGIN=http://example.invalid
EOF

python3 - "$TMP" <<'PY'
import json, os, subprocess, sys
tmp = sys.argv[1]
base = [
    "docker", "compose", "--env-file", f"{tmp}/compose.env",
    "-f", "docker-compose.yml", "config", "--format", "json",
]
env = os.environ.copy()
env.pop("BACKUP_UI", None)
env.pop("COMPOSE_PROFILES", None)
doc = json.loads(subprocess.check_output(base, env=env))
if "backup" in doc["services"]:
    raise SystemExit("base compose file defines backup")

def render(backup_ui, profiles):
    cmd = [
        "docker", "compose", "--env-file", f"{tmp}/compose.env",
        "-f", "docker-compose.yml", "-f", "docker-compose.supabase.yml",
    ]
    for profile in profiles:
        cmd.extend(["--profile", profile])
    cmd.extend(["config", "--format", "json"])
    run_env = env.copy()
    if backup_ui is None:
        run_env.pop("BACKUP_UI", None)
    else:
        run_env["BACKUP_UI"] = backup_ui
    return json.loads(subprocess.check_output(cmd, env=run_env))

def assert_profile(backup_ui, profile):
    doc = render(backup_ui, ["with-local-db", profile])
    svc = doc["services"].get("backup")
    if svc is None:
        raise SystemExit(f"backup missing for {backup_ui!r} profile {profile}")
    if svc.get("profiles") != [profile]:
        raise SystemExit(f"profiles {svc.get('profiles')!r} != [{profile!r}]")
    if svc.get("ports"):
        raise SystemExit(f"ports published: {svc.get('ports')!r}")
    targets = sorted(item.get("target") for item in svc.get("volumes") or [])
    if targets != ["/backups", "/keys", "/storage"]:
        raise SystemExit(f"volumes {targets!r}")

def assert_absent(backup_ui, profiles):
    doc = render(backup_ui, profiles)
    if "backup" in doc["services"]:
        raise SystemExit(f"backup started for {backup_ui!r} profiles {profiles}")

assert_absent(None, ["with-local-db"])
assert_profile(None, "off")
assert_profile("hosted", "hosted")
assert_profile("selfhosted", "selfhosted")
assert_absent("selfhosted", ["with-local-db"])
assert_absent(None, ["with-local-db", "selfhosted"])
PY

echo "backup roundtrip ok"
