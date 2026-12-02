#!/bin/sh
set -eu
if (set -o pipefail) 2>/dev/null; then
  set -o pipefail
fi
umask 077

RUN_ID=
RUN_ARCHIVE=
RUN_BYTES=
RUN_ERROR=
HTTP_METHOD=
HTTP_TARGET=
HTTP_VERSION=
HTTP_AUTH=

enabled() {
  [ "${BACKUP_UI:-}" = "selfhosted" ]
}

require_int() {
  case ${1:-} in
    ''|*[!0-9]*) return 1 ;;
    *) return 0 ;;
  esac
}

strip_zeros() {
  v=$(printf '%s' "$1" | sed 's/^0*//')
  if [ -z "$v" ]; then
    printf '%s' 0
  else
    printf '%s' "$v"
  fi
}

redact() {
  printf '%s' "$1" | sed -E 's#(postgres(ql)?://)([^:/@]+):[^@]*@#\1\3:***@#g' | tr '\n' ' ' | tr '\r' ' ' | cut -c 1-2000
}

json_escape() {
  awk 'BEGIN { ORS="" }
    {
      gsub(/\\/, "\\\\")
      gsub(/"/, "\\\"")
      gsub(/\r/, "\\r")
      gsub(/\t/, "\\t")
      if (NR > 1) printf "\\n"
      printf "%s", $0
    }
  '
}

shred_file() {
  if [ -n "${1:-}" ] && [ -f "$1" ]; then
    shred -u "$1" 2>/dev/null || rm -f "$1"
  fi
}

shred_tree() {
  if [ -n "${1:-}" ] && [ -d "$1" ]; then
    find "$1" -type f -exec shred -u {} \; 2>/dev/null || true
    rm -rf "$1"
  fi
}

sweep_stale() {
  find /backups -maxdepth 1 -type f \( -name '.partial-*' -o -name '.err.*' \) -exec shred -u {} \; 2>/dev/null || true
  find /backups -maxdepth 1 -type d -name '.stage.*' | while IFS= read -r dir; do
    [ -n "$dir" ] || continue
    find "$dir" -type f -exec shred -u {} \; 2>/dev/null || true
    rm -rf "$dir"
  done
}

mark_failure() {
  msg=$(redact "$1") || msg="backup failed"
  if [ -z "$msg" ]; then
    msg="backup failed"
  fi
  RUN_ERROR=$msg
  printf '%s\n' "$msg" >&2
  if [ -z "${RUN_ID:-}" ] || [ -z "${DATABASE_URL:-}" ]; then
    return 0
  fi
  if ! psql "$DATABASE_URL" -q -v ON_ERROR_STOP=1 -v id="$RUN_ID" -v err="$msg" >/dev/null <<'SQL'
UPDATE public.backup_runs
SET status = 'failure',
    finished_at = now(),
    error = left(:'err', 2000)
WHERE id = :'id'::bigint
  AND status = 'running';
SQL
  then
    printf '%s\n' "could not record backup failure" >&2
  fi
}

release_lock() {
  if [ "${lock_held:-0}" -eq 1 ]; then
    flock -u 9 2>/dev/null || true
    lock_held=0
  fi
  exec 9>&- 2>/dev/null || true
}

cleanup_run() {
  shred_file "${errf:-}"
  errf=
  shred_file "${partial:-}"
  partial=
  shred_tree "${stage:-}"
  stage=
  release_lock
}

schedule_epoch() {
  hour=${BACKUP_HOUR_UTC:-2}
  minute=${BACKUP_MINUTE_UTC:-15}
  require_int "$hour" || return 1
  require_int "$minute" || return 1
  hour=$(strip_zeros "$hour")
  minute=$(strip_zeros "$minute")
  if [ "$hour" -gt 23 ] || [ "$minute" -gt 59 ]; then
    return 1
  fi
  hour_pad=$(printf '%02d' "$hour")
  minute_pad=$(printf '%02d' "$minute")
  today=$(date -u +%Y-%m-%d)
  target=$(date -u -d "${today} ${hour_pad}:${minute_pad}:00" +%s) || return 1
  now=$(date -u +%s)
  if [ "$target" -le "$now" ]; then
    target=$((target + 86400))
  fi
  now=$(date -u +%s)
  delta=$((target - now))
  if [ "$delta" -le 0 ] || [ "$delta" -gt 86400 ]; then
    return 1
  fi
  printf '%s\n' "$target"
}

prune_archives() {
  keep=${BACKUP_KEEP:-14}
  require_int "$keep" || return 1
  keep=$(strip_zeros "$keep")
  list=$(find /backups -maxdepth 1 -type f -name 'backup-*.age' | sort)
  if [ -z "$list" ]; then
    return 0
  fi
  count=$(printf '%s\n' "$list" | wc -l | tr -d ' ')
  remove=$((count - keep))
  if [ "$remove" -le 0 ]; then
    return 0
  fi
  printf '%s\n' "$list" | awk -v n="$remove" 'NR <= n { print }' | while IFS= read -r old; do
    [ -n "$old" ] || continue
    if ! shred -u "$old" 2>/dev/null; then
      printf '%s\n' "shred failed" >&2
      rm -f "$old" || true
    fi
  done
}

run_backup() {
  RUN_ID=
  RUN_ARCHIVE=
  RUN_BYTES=
  RUN_ERROR=
  errf=
  partial=
  stage=
  lock_held=0
  if [ ! -d /backups ]; then
    printf '%s\n' "backup directory is missing" >&2
    return 1
  fi
  if ! chmod 0700 /backups; then
    printf '%s\n' "could not protect backup directory" >&2
    return 1
  fi
  exec 9>/backups/.lock || return 1
  if ! flock -n 9; then
    printf '%s\n' "backup already running" >&2
    exec 9>&- 2>/dev/null || true
    return 10
  fi
  lock_held=1
  sweep_stale
  if [ -z "${DATABASE_URL:-}" ]; then
    printf '%s\n' "DATABASE_URL is not set" >&2
    cleanup_run
    return 1
  fi
  errf=$(mktemp /backups/.err.XXXXXX)
  if ! psql "$DATABASE_URL" -q -v ON_ERROR_STOP=1 >/dev/null 2>"$errf" <<'SQL'
UPDATE public.backup_runs
SET status = 'failure',
    finished_at = now(),
    error = 'interrupted'
WHERE status = 'running';
SQL
  then
    msg=$(cat "$errf" 2>/dev/null || true)
    printf '%s\n' "$(redact "$msg")" >&2
    cleanup_run
    return 1
  fi
  if ! RUN_ID=$(psql "$DATABASE_URL" -q -v ON_ERROR_STOP=1 -tA -c "INSERT INTO public.backup_runs (started_at, status) VALUES (now(), 'running') RETURNING id;" 2>"$errf"); then
    msg=$(cat "$errf" 2>/dev/null || true)
    printf '%s\n' "$(redact "$msg")" >&2
    RUN_ID=
    cleanup_run
    return 1
  fi
  case $RUN_ID in
    ''|*[!0-9]*)
      mark_failure "backup run id was not returned"
      cleanup_run
      return 1
      ;;
  esac
  keep=${BACKUP_KEEP:-14}
  if ! require_int "$keep"; then
    mark_failure "BACKUP_KEEP is not an integer"
    cleanup_run
    return 1
  fi
  if [ ! -f /keys/recipient.pub ]; then
    mark_failure "recipient public key is missing"
    cleanup_run
    return 1
  fi
  stage=$(mktemp -d /backups/.stage.XXXXXX) || {
    mark_failure "could not create staging directory"
    cleanup_run
    return 1
  }
  chmod 0700 "$stage" || {
    mark_failure "could not protect staging directory"
    cleanup_run
    return 1
  }
  mkdir -p "$stage/storage" || {
    mark_failure "could not create storage staging directory"
    cleanup_run
    return 1
  }
  chmod 0700 "$stage/storage" || {
    mark_failure "could not protect storage staging directory"
    cleanup_run
    return 1
  }
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
  partial="/backups/.partial-${stamp}.age"
  name="backup-${stamp}.age"
  if ! pg_dump --format=custom --no-password --file="$stage/db.dump" "$DATABASE_URL" >"$errf" 2>&1; then
    msg=$(cat "$errf" 2>/dev/null || true)
    mark_failure "$msg"
    cleanup_run
    return 1
  fi
  if [ ! -d /storage ] || ! cp -a /storage/. "$stage/storage/"; then
    mark_failure "storage copy failed"
    cleanup_run
    return 1
  fi
  if ! tar -C "$stage" -cf - db.dump storage | age -R /keys/recipient.pub -o "$partial"; then
    mark_failure "archive encryption failed"
    cleanup_run
    return 1
  fi
  if ! chmod 0600 "$partial"; then
    mark_failure "could not protect archive"
    cleanup_run
    return 1
  fi
  if [ -e "/backups/$name" ]; then
    mark_failure "archive already exists"
    cleanup_run
    return 1
  fi
  if ! mv "$partial" "/backups/$name"; then
    mark_failure "could not publish archive"
    cleanup_run
    return 1
  fi
  partial=
  bytes=$(wc -c < "/backups/$name" | tr -d ' ')
  if ! updated=$(psql "$DATABASE_URL" -q -v ON_ERROR_STOP=1 -tA -v id="$RUN_ID" -v bytes="$bytes" -v archive_name="$name" 2>"$errf" <<'SQL'
UPDATE public.backup_runs
SET status = 'success',
    finished_at = now(),
    bytes = :'bytes'::bigint,
    archive_name = :'archive_name',
    error = NULL
WHERE id = :'id'::bigint
  AND status = 'running'
RETURNING id;
SQL
  ); then
    msg=$(cat "$errf" 2>/dev/null || true)
    mark_failure "$msg"
    cleanup_run
    return 1
  fi
  if [ -z "$updated" ]; then
    mark_failure "could not record backup success"
    cleanup_run
    return 1
  fi
  RUN_ARCHIVE=$name
  RUN_BYTES=$bytes
  RUN_ERROR=
  shred_tree "$stage"
  stage=
  shred_file "$errf"
  errf=
  if ! prune_archives; then
    printf '%s\n' "retention failed" >&2
  fi
  cleanup_run
  return 0
}

cmd_init_keys() {
  enabled || exit 1
  force=0
  if [ "${1:-}" = "--force" ]; then
    force=1
  elif [ -n "${1:-}" ]; then
    printf '%s\n' "unknown argument" >&2
    exit 1
  fi
  mkdir -p /keys
  chmod 0700 /keys
  if [ -f /keys/recipient.pub ] && [ "$force" -ne 1 ]; then
    printf '%s\n' "recipient.pub already exists" >&2
    exit 1
  fi
  identity=
  trap 'unset identity' EXIT
  errf=$(mktemp)
  identity=$(age-keygen 2>"$errf" && printf x) || {
    cat "$errf" >&2
    shred_file "$errf"
    unset identity
    exit 1
  }
  shred_file "$errf"
  identity=${identity%x}
  case $identity in
    *AGE-SECRET-KEY*) ;;
    *)
      printf '%s\n' "age-keygen did not emit an identity" >&2
      unset identity
      exit 1
      ;;
  esac
  pub=$(printf '%s' "$identity" | age-keygen -y) || {
    printf '%s\n' "age-keygen -y failed to read the identity from stdin" >&2
    unset identity
    exit 1
  }
  case $pub in
    age1*) ;;
    *)
      printf '%s\n' "age-keygen -y did not emit a public key" >&2
      unset identity
      exit 1
      ;;
  esac
  tmp=$(mktemp /keys/.recipient.pub.XXXXXX)
  if ! printf '%s\n' "$pub" > "$tmp"; then
    shred_file "$tmp"
    unset identity
    exit 1
  fi
  chmod 0644 "$tmp"
  mv -f "$tmp" /keys/recipient.pub
  rm -f /keys/.recipient.pub.* 2>/dev/null || true
  printf '%s\n' "a lost private key makes archives encrypted to this public key unrecoverable" >&2
  if [ "$force" -eq 1 ]; then
    printf '%s\n' "archives encrypted to the previous public key do not open with the new private key" >&2
  fi
  printf '%s' "$identity"
  unset identity
}

cmd_run() {
  enabled || exit 1
  rc=0
  run_backup || rc=$?
  if [ "$rc" -eq 10 ]; then
    exit 1
  fi
  exit "$rc"
}

cmd_next_run() {
  enabled || exit 1
  epoch=$(schedule_epoch) || {
    printf '%s\n' "invalid backup schedule" >&2
    exit 1
  }
  date -u -d "@${epoch}" +%Y-%m-%dT%H:%M:%SZ
}

cmd_daemon() {
  if ! enabled; then
    printf '%s\n' "backup disabled" >&2
    exit 0
  fi
  socat TCP-LISTEN:8079,bind=0.0.0.0,reuseaddr,fork EXEC:"/usr/local/bin/backup http" &
  socat_pid=$!
  trap 'kill "$socat_pid" 2>/dev/null || true; exit 0' INT TERM
  sleep 0.2
  if ! kill -0 "$socat_pid" 2>/dev/null; then
    printf '%s\n' "backup listener failed to start" >&2
    exit 1
  fi
  while true; do
    epoch=$(schedule_epoch) || {
      printf '%s\n' "invalid backup schedule" >&2
      kill "$socat_pid" 2>/dev/null || true
      exit 1
    }
    now=$(date -u +%s)
    delay=$((epoch - now))
    if [ "$delay" -lt 1 ]; then
      delay=1
    fi
    sleep "$delay" || true
    run_backup || true
  done
}

respond() {
  code=$1
  reason=$2
  body=$3
  len=$(printf '%s' "$body" | wc -c | tr -d ' ')
  printf 'HTTP/1.0 %s %s\r\nContent-Type: application/json\r\nContent-Length: %s\r\nConnection: close\r\n\r\n%s' \
    "$code" "$reason" "$len" "$body"
}

read_http_request() {
  buf=
  endpat=$(printf '\r\n\r\n'; printf x)
  endpat=${endpat%x}
  while [ "${#buf}" -lt 8192 ]; do
    b=$(dd bs=1 count=1 2>/dev/null; printf x)
    b=${b%x}
    if [ -z "$b" ]; then
      return 1
    fi
    buf="${buf}${b}"
    case $buf in
      *"$endpat") break ;;
    esac
  done
  case $buf in
    *"$endpat") ;;
    *) return 1 ;;
  esac
  nl=$(printf '\r\n'; printf x)
  nl=${nl%x}
  request_line=${buf%%"$nl"*}
  rest=${buf#*"$nl"}
  HTTP_METHOD=${request_line%% *}
  remainder=${request_line#* }
  HTTP_TARGET=${remainder%% *}
  HTTP_VERSION=${remainder#* }
  HTTP_AUTH=
  auth_seen=0
  while [ -n "$rest" ]; do
    line=${rest%%"$nl"*}
    case $rest in
      *"$nl"*) rest=${rest#*"$nl"} ;;
      *) rest= ;;
    esac
    if [ -z "$line" ]; then
      break
    fi
    name=$(printf '%s' "$line" | cut -d: -f1 | tr 'A-Z' 'a-z' | tr -d ' \t')
    if [ "$name" = "authorization" ] && [ "$auth_seen" -eq 0 ]; then
      auth_seen=1
      HTTP_AUTH=${line#*:}
      HTTP_AUTH=${HTTP_AUTH# }
    fi
  done
  return 0
}

hash_hex() {
  printf '%s' "$1" | sha256sum | awk '{print $1}'
}

cmd_http() {
  enabled || exit 1
  if ! read_http_request; then
    respond 400 "Bad Request" '{"status":"failure","error":"bad request"}'
    exit 0
  fi
  if [ -z "${BACKUP_TRIGGER_TOKEN:-}" ]; then
    respond 401 "Unauthorized" '{"status":"failure","error":"unauthorized"}'
    exit 0
  fi
  token=
  case $HTTP_AUTH in
    "Bearer "*) token=${HTTP_AUTH#"Bearer "} ;;
  esac
  got=$(hash_hex "$token")
  want=$(hash_hex "$BACKUP_TRIGGER_TOKEN")
  unset token
  HTTP_AUTH=
  if [ -z "$got" ] || [ "$got" != "$want" ]; then
    respond 401 "Unauthorized" '{"status":"failure","error":"unauthorized"}'
    exit 0
  fi
  case $HTTP_VERSION in
    HTTP/1.0|HTTP/1.1) ;;
    *)
      respond 400 "Bad Request" '{"status":"failure","error":"bad request"}'
      exit 0
      ;;
  esac
  if [ "$HTTP_METHOD" != "POST" ]; then
    respond 405 "Method Not Allowed" '{"status":"failure","error":"method not allowed"}'
    exit 0
  fi
  if [ "$HTTP_TARGET" != "/run" ]; then
    respond 404 "Not Found" '{"status":"failure","error":"not found"}'
    exit 0
  fi
  rc=0
  run_backup || rc=$?
  if [ "$rc" -eq 10 ]; then
    respond 409 "Conflict" '{"status":"failure","error":"already running"}'
    exit 0
  fi
  if [ "$rc" -ne 0 ]; then
    esc=$(printf '%s' "${RUN_ERROR:-backup failed}" | json_escape)
    respond 500 "Internal Server Error" "{\"status\":\"failure\",\"error\":\"${esc}\"}"
    exit 0
  fi
  case $RUN_ID in
    ''|*[!0-9]*)
      respond 500 "Internal Server Error" '{"status":"failure","error":"backup failed"}'
      exit 0
      ;;
  esac
  case $RUN_BYTES in
    ''|*[!0-9]*)
      respond 500 "Internal Server Error" '{"status":"failure","error":"backup failed"}'
      exit 0
      ;;
  esac
  case $RUN_ARCHIVE in
    backup-[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z.age) ;;
    *)
      respond 500 "Internal Server Error" '{"status":"failure","error":"backup failed"}'
      exit 0
      ;;
  esac
  respond 200 "OK" "{\"status\":\"success\",\"id\":${RUN_ID},\"archive_name\":\"${RUN_ARCHIVE}\",\"bytes\":${RUN_BYTES}}"
  exit 0
}

refuse_identity_path() {
  case $1 in
    /keys|/keys/*|/backups|/backups/*)
      printf '%s\n' "identity must not be stored under /keys or /backups" >&2
      exit 1
      ;;
  esac
}

cmd_restore() {
  enabled || exit 1
  archive=
  database_url=
  storage_dir=
  identity=
  while [ $# -gt 0 ]; do
    case $1 in
      --archive)
        [ $# -ge 2 ] || { printf '%s\n' "missing --archive value" >&2; exit 1; }
        archive=$2
        shift 2
        ;;
      --database-url)
        [ $# -ge 2 ] || { printf '%s\n' "missing --database-url value" >&2; exit 1; }
        database_url=$2
        shift 2
        ;;
      --storage-dir)
        [ $# -ge 2 ] || { printf '%s\n' "missing --storage-dir value" >&2; exit 1; }
        storage_dir=$2
        shift 2
        ;;
      --identity)
        [ $# -ge 2 ] || { printf '%s\n' "missing --identity value" >&2; exit 1; }
        identity=$2
        shift 2
        ;;
      *)
        printf '%s\n' "unknown argument" >&2
        exit 1
        ;;
    esac
  done
  if [ -z "$archive" ] || [ -z "$database_url" ] || [ -z "$storage_dir" ] || [ -z "$identity" ]; then
    printf '%s\n' "restore requires --archive, --database-url, --storage-dir, and --identity" >&2
    exit 1
  fi
  if [ ! -f "$archive" ] || [ ! -f "$identity" ]; then
    printf '%s\n' "archive and identity must be files" >&2
    exit 1
  fi
  refuse_identity_path "$identity"
  id_real=$(readlink -f -- "$identity") || {
    printf '%s\n' "identity path cannot be resolved" >&2
    exit 1
  }
  refuse_identity_path "$id_real"
  mkdir -p "$storage_dir"
  store_real=$(readlink -f -- "$storage_dir") || {
    printf '%s\n' "storage directory cannot be resolved" >&2
    exit 1
  }
  case $store_real in
    /|/keys|/keys/*|/backups|/backups/*)
      printf '%s\n' "storage directory is not a restore target" >&2
      exit 1
      ;;
  esac
  stage=$(mktemp -d)
  chmod 0700 "$stage"
  trap 'find "$stage" -type f -exec shred -u {} \; 2>/dev/null || true; rm -rf "$stage" || true; true' EXIT
  errf=$(mktemp)
  chmod 0600 "$errf"
  if ! age -d -i "$identity" -o "$stage/archive.tar" "$archive" >"$errf" 2>&1; then
    printf '%s\n' "$(redact "$(cat "$errf")")" >&2
    shred_file "$errf"
    exit 1
  fi
  if ! tar -C "$stage" -xf "$stage/archive.tar" >"$errf" 2>&1; then
    printf '%s\n' "$(redact "$(cat "$errf")")" >&2
    shred_file "$errf"
    exit 1
  fi
  shred_file "$stage/archive.tar"
  if [ ! -f "$stage/db.dump" ] || [ ! -d "$stage/storage" ]; then
    printf '%s\n' "archive is missing db.dump or storage" >&2
    shred_file "$errf"
    exit 1
  fi
  if ! pg_restore --clean --if-exists --no-owner --no-password --exit-on-error --dbname="$database_url" "$stage/db.dump" >"$errf" 2>&1; then
    printf '%s\n' "$(redact "$(cat "$errf")")" >&2
    shred_file "$errf"
    exit 1
  fi
  incoming=$(mktemp -d "$store_real/.incoming.XXXXXX") || {
    printf '%s\n' "storage restore failed" >&2
    shred_file "$errf"
    exit 1
  }
  if ! cp -a "$stage/storage/." "$incoming/"; then
    rm -rf "$incoming"
    printf '%s\n' "storage restore failed" >&2
    shred_file "$errf"
    exit 1
  fi
  find "$store_real" -mindepth 1 -maxdepth 1 ! -name "$(basename "$incoming")" -exec rm -rf {} +
  find "$incoming" -mindepth 1 -maxdepth 1 -exec mv {} "$store_real/" \;
  rmdir "$incoming" 2>/dev/null || rm -rf "$incoming"
  shred_file "$errf"
}

cmd=${1:-}
if [ $# -gt 0 ]; then
  shift
fi
case $cmd in
  init-keys) cmd_init_keys "$@" ;;
  run) cmd_run "$@" ;;
  restore) cmd_restore "$@" ;;
  daemon) cmd_daemon "$@" ;;
  http) cmd_http "$@" ;;
  next-run) cmd_next_run "$@" ;;
  *)
    printf '%s\n' "usage: backup init-keys|run|restore|daemon|http|next-run" >&2
    exit 1
    ;;
esac
