# Backup and restore

Every night one encrypted copy of the whole database goes to private storage at another company. A copy counts only after a restore has been proven with it.

## What makes a copy

`backend/scripts/backup-db.mjs`, in the image built from `backend/backup.Dockerfile`:

1. Reads the totals (rows of every table, money of every ISP) and dumps the database **at the same moment**.
2. Encrypts both with `BACKUP_ENCRYPTION_KEY` (OpenPGP, AES-256), opens the result again and compares it.
3. Uploads to `db-backups/daily/`, and on the 1st also to `db-backups/monthly/`.
4. Calls `BACKUP_PING_URL`. If the call does not come, the outside monitor sends the alert.

It fails, loudly, when a setting is missing, the database holds no ISPs, or the copy cannot be opened.

| Setting | Meaning |
| --- | --- |
| `MIGRATION_DATABASE_URL` | Owner connection |
| `BACKUP_ENCRYPTION_KEY` | `openssl rand -base64 32`. Not the same as `DATA_ENCRYPTION_KEY`. Keep it in the password manager and offline |
| `BACKUP_S3_BUCKET`, `_REGION`, `_ENDPOINT`, `_ACCESS_KEY_ID`, `_SECRET_ACCESS_KEY` | A **private** bucket. Not `S3_BUCKET`, which serves logos to the public |
| `BACKUP_PING_URL` | Check-in address of the monitor |

In the storage, set rules that delete `daily/` after 35 days and `monthly/` after 12 months, and turn on versioning or object lock if it is offered. The storage must allow files of the database's size.

## Proving a restore

Never into staging, and never into the live database. Use a temporary, closed database that is deleted afterwards. Type the **saved** `DATA_ENCRYPTION_KEY`, not the one shown by the hosting company: the test is whether the saved one works.

```
docker run --rm -v <folder>:/copies \
  -e RESTORE_DATABASE_URL -e BACKUP_ENCRYPTION_KEY -e DATA_ENCRYPTION_KEY \
  netport-backup:dev node scripts/restore-db.mjs /copies/netport-<time>Z
```

On Windows, `backend/scripts/restore-test.ps1` does all of this: it takes the newest copy in Downloads, asks for both keys in a hidden box, and restores into a database that lives only in memory, without internet, and is removed at the end.

It refuses a database that already holds tables. It ends with `RESTORE PROVEN` only when every table has the same rows, every ISP the same money, every stored password and key opens, and a wrong key opens none. It prints numbers only.

Do it before the first paying ISP, after any change to these scripts, and every three months. Record the date, the copy used, the time it took and who did it.

## Testing a release on a copy of the live data

Before a release that changes the database, with a fresh copy (both `.gpg` files) in Downloads:

```
powershell -ExecutionPolicy Bypass -File backend\scripts\restore-test.ps1 -ReleaseTest
```

After `RESTORE PROVEN` it runs the waiting database changes on the closed copy, as a release does (`backend/scripts/release-test.mjs`), and checks that old information, balances and payment codes stay the same and that each ISP still sees only its own. It prints totals only. Release only after `RELEASE TEST PASSED`. The checks for typed codes and router keys belong to changes 0047 and 0049: adjust them for later releases.

## A real recovery

1. Create an empty database, restore as above, and wait for `RESTORE PROVEN`.
2. Give the API's user its rights: `node scripts/app-db-role.js ensure`.
3. Keep the same `DATA_ENCRYPTION_KEY`, `TOKEN_HASH_SECRET` and `JWT_ACCESS_SECRET`.
4. Point `MIGRATION_DATABASE_URL` (and `DATABASE_URL` if set) at it and restart.
5. Payments received after the copy are not in it. Import the M-Pesa statement for the missing hours before customers are switched off.

## Checking the tools

```
cd backend
docker build -f backup.Dockerfile -t netport-backup:dev .
RUN_BACKUP_E2E=1 npx jest test/backup-restore
```

The test makes a copy, restores it as an owner who is not a superuser, and tries a wrong key, a damaged file and a used database.
