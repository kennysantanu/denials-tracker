# Back up and restore

Backups stay off until `BACKUP_UI` is `selfhosted`. The sidecar is the `backup` service in `docker-compose.supabase.yml`.

## Turn backups on

Set these values for the process that runs Compose. Select the `selfhosted` profile in the same environment.

```sh
BACKUP_UI=selfhosted
COMPOSE_PROFILES=selfhosted
BACKUP_TRIGGER_TOKEN=replace-with-a-long-random-token
BACKUP_HOUR_UTC=2
BACKUP_MINUTE_UTC=15
BACKUP_KEEP=14
```

`BACKUP_HOUR_UTC` and `BACKUP_MINUTE_UTC` are the daily UTC time. The default is 02:15 UTC. `BACKUP_KEEP` is how many archives to keep. The default is 14.

Create the age recipient once. Store the private key outside the server.

```sh
umask 077
docker compose --profile selfhosted \
  -f docker-compose.yml -f docker-compose.supabase.yml \
  run --rm --no-deps backup init-keys > /secure/denials-tracker-backup.key
```

`init-keys` prints the private key once on standard output. The server keeps only `/keys/recipient.pub`.

Start the sidecar. It waits until the next window. It does not take a backup when the container starts.

```sh
docker compose --profile selfhosted \
  -f docker-compose.yml -f docker-compose.supabase.yml \
  up -d backup
```

The nightly job is crash-consistent and does not stop the app. `shred` is best-effort on SSD and copy-on-write disks.

Run a backup from the operator shell.

```sh
docker compose --profile selfhosted \
  -f docker-compose.yml -f docker-compose.supabase.yml \
  run --rm backup run
```

From a container on the Compose network, send `POST http://backup:8079/run` with `Authorization: Bearer` and the trigger token. Compose does not publish port 8079 on the host. If `BACKUP_TRIGGER_TOKEN` is empty, every trigger is refused. The nightly job does not use the token.

```sh
docker compose --profile selfhosted \
  -f docker-compose.yml -f docker-compose.supabase.yml \
  exec backup \
  sh -c 'printf "POST /run HTTP/1.1\r\nHost: backup\r\nAuthorization: Bearer %s\r\nContent-Length: 0\r\nConnection: close\r\n\r\n" "$BACKUP_TRIGGER_TOKEN" | socat - TCP:127.0.0.1:8079'
```

The request body is ignored. The caller sees one of these results.

- A success response is `{"status":"success","id":N,"archive_name":"backup-YYYYMMDDTHHMMSSZ.age","bytes":N}`.
- A failed backup returns 500 and `{"status":"failure","error":"..."}`.
- A request while a backup holds the lock returns 409.
- Any other path returns 404.
- Any other method returns 405.
- A missing or wrong token returns 401.

## Admin screen

Open Settings, then Admin, then Backups at `/setting/admin/backups`.

The nav item and the history appear only when `BACKUP_UI` is exactly `selfhosted`. Any other value hides the nav item. Opening the URL directly shows a short note that links to the Supabase dashboard, under Database, then Backups.

**Back up now** sends `POST /api/v1/backups/run` on the server. The server calls the sidecar with `BACKUP_TRIGGER_TOKEN`. The browser never receives the token. When the screen is off, that route returns 404.

Scheduled runs stay in `backup_runs` only. A scheduled run has no user, and that table already records it. A manual trigger also writes one `audit_log` row with action `trigger`. The screen has no download and no restore.

## Restore a backup

Tell users the app will be down.

Stop the app and the Supabase containers.

```sh
docker compose --profile selfhosted \
  -f docker-compose.yml -f docker-compose.supabase.yml \
  stop
```

Copy the archive out of the backup volume. `docker volume ls` lists the volume whose name ends in `backup-archives`.

```sh
docker run --rm \
  -v VOLUME_BACKUP_ARCHIVES:/backups:ro \
  -v "$PWD":/out \
  postgres:15-alpine \
  cp /backups/backup-YYYYMMDDTHHMMSSZ.age /out/
```

Decrypt with `age` and the admin private key.

```sh
age -d -i /secure/denials-tracker-backup.key \
  -o backup.tar backup-YYYYMMDDTHHMMSSZ.age
mkdir restore-stage
tar -C restore-stage -xf backup.tar
```

Start only the database so `pg_restore` has a server. Leave the app and the other Supabase containers stopped.

```sh
docker compose --profile selfhosted \
  -f docker-compose.yml -f docker-compose.supabase.yml \
  start db
```

Restore the database. Then replace the storage volume with `storage/` from the archive. `docker volume ls` lists the volume whose name ends in `supabase-storage-data`. On the host, use the loopback URL. The database port is published on `127.0.0.1` only.

```sh
pg_restore --clean --if-exists --no-owner --no-password --exit-on-error --single-transaction \
  --dbname "postgres://postgres:PASSWORD@127.0.0.1:5432/postgres" \
  restore-stage/db.dump
docker run --rm \
  -v VOLUME_STORAGE:/var/lib/storage \
  postgres:15-alpine \
  find /var/lib/storage -mindepth 1 -maxdepth 1 -exec rm -rf {} +
docker run --rm \
  -v VOLUME_STORAGE:/var/lib/storage \
  -v "$PWD/restore-stage/storage":/from:ro \
  postgres:15-alpine \
  cp -a /from/. /var/lib/storage/
```

Shred the plaintext dump. `shred` is best-effort on SSD and copy-on-write disks.

```sh
shred -u restore-stage/db.dump backup.tar
```

Start the stack. `up -d` runs pending migrations before the app starts. To undo a bad migration, restore the database and check out the matching older app revision before starting the stack. `pg_restore --clean` only drops objects present in the backup; objects created by later migrations remain and must be dropped first.

```sh
docker compose --profile selfhosted \
  -f docker-compose.yml -f docker-compose.supabase.yml \
  up -d
```

Check a known row and a known file.

```sh
psql "postgres://postgres:PASSWORD@127.0.0.1:5432/postgres" \
  -c "SELECT id FROM public.denials ORDER BY id DESC LIMIT 1;"
docker run --rm -v VOLUME_STORAGE:/storage:ro postgres:15-alpine \
  sha256sum /storage/path/to/known-file
```

The restored `backup_runs` row for that archive can still say `running`. The dump is taken before the row is marked success.

You can run `backup restore` instead of the decrypt, `pg_restore`, and storage copy while the database is running and the app is stopped. `backup restore` replaces every file in `--storage-dir`. Mount the private key outside `/keys` and `/backups`. The Compose network is `denials-tracker-prod_default` when `ENV` is unset.

```sh
docker run --rm --network denials-tracker-prod_default \
  -e BACKUP_UI=selfhosted \
  -v VOLUME_BACKUP_ARCHIVES:/backups:ro \
  -v VOLUME_STORAGE:/storage-restore \
  -v /secure/denials-tracker-backup.key:/identity:ro \
  denials-tracker-backup:prod \
  restore \
  --archive /backups/backup-YYYYMMDDTHHMMSSZ.age \
  --database-url "postgres://postgres:PASSWORD@db:5432/postgres" \
  --storage-dir /storage-restore \
  --identity /identity
```

## Handle age keys

`backup init-keys` prints the private key once. The server keeps only `/keys/recipient.pub`. Store the private key outside the server. A lost private key makes archives encrypted to this public key unrecoverable.

Replace the public key only when you mean to.

```sh
umask 077
docker compose --profile selfhosted \
  -f docker-compose.yml -f docker-compose.supabase.yml \
  run --rm --no-deps backup init-keys --force > /secure/denials-tracker-backup-new.key
```

`--force` replaces `/keys/recipient.pub`. It does not rewrite old archives. Archives encrypted to the previous public key do not open with the new private key.
