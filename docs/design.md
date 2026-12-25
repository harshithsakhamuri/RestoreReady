# RestoreReady: design

How RestoreReady works, the rules it keeps, and why it was built this way.

## 1. Purpose

RestoreReady proves a MongoDB backup works by actually restoring it. Teams often find out a backup is broken only after losing the original data. The main user is a developer or small team without a database specialist.

Flow: register a database > back it up > restore it into a temporary database > compare every document > show a clear report > delete the temporary database.

Demo: a sample shop with 50,000 orders passes its test. The live orders are deleted and Recover brings them back. Then a damaged copy is tested and the app reports exactly 320 missing orders.

**Goals:** small, finished, tested and easy to explain.
**Out of scope:** login, alerts, cloud storage, other database types, very large databases, a choice of themes, deployment, scheduled tests.
**It has failed if** it ever reports a pass for changed data, or changes any database other than the sample shop, its own records and its own temporary databases.

## 2. Approaches considered

| Decision | Chosen | Rejected, and why |
|---|---|---|
| Fingerprint | SHA-256 of the raw BSON bytes MongoDB sends | SHA-256 of canonical Extended JSON. Tested: it gave a false match when number-like field names were reordered, and when text shaped like `{"$oid": ...}` turned into an ObjectId. It was also slower (227 ms against 30 ms for 50,000 small documents) |
| Backup format | Gzipped JSON lines, canonical Extended JSON: readable and easy to explain | `mongodump`: an extra tool to install, and it hides the part worth showing |
| Comparison | Fingerprints saved at backup time | Comparing with live data, which keeps changing |
| Long operations | Background job, reply 202, page polls | One long request: times out and shows no progress |

## 3. Technology

- Plain JavaScript (ES modules), Node 22.12+, npm workspaces `server/` and `client/`.
- Express 5, Mongoose 9, React 19 with Vite 8, **React Router 7** (version 8 needs Node 22.22+), plain CSS.
- Server tests: Node's test runner and Supertest. Client tests: Vitest. Any extra test library must support Node 22.12.
- Use the MongoDB driver bundled with Mongoose (`mongoose.mongo`, including `mongoose.mongo.BSON`). A second driver version causes ObjectId mismatches.
- Everything is free and needs no Docker.

### MongoDB connection
- If `MONGODB_URI` is set, use it.
- Otherwise the server starts a local MongoDB with `mongodb-memory-server-core`, version 9.0.9, `storageEngine: 'wiredTiger'`, `dbPath: .data/mongo` (create the folder first), and stops it with `stop({ doCleanup: false })`. The first run downloads about 950 MB. After a crash the old MongoDB can hold the folder for a few seconds (`DBPathInUse`), so retry for up to 15 seconds before giving up.
- `npm run dev` starts client and server together. It does not auto-restart the server on file changes, because in automatic mode a restart could clash with MongoDB's lock on the data folder. `npm run dev:watch` is the same but restarts the server after code changes; use it only when `MONGODB_URI` is set.
- **Smart App Control:** this Windows feature can block `mongod.exe` because it is unsigned. It blocked 8.0.15 on the development PC but allowed 9.0.9. Node reports only `spawn UNKNOWN`. When local MongoDB cannot start, the web server must still run. The terminal shows, and every API route returns as 503 `DATABASE_UNAVAILABLE`, plain advice: Windows may have blocked MongoDB; set `MONGODB_URI` in `.env` to a MongoDB you can reach, then restart. Never show the raw error to the user.
- Automatic MongoDB 9.0.9 started once on the development PC (Windows 11, Smart App Control on). Do not promise it works on every Windows PC.
- Developed against MongoDB 9.0 inside WSL2 (Ubuntu 26.04) through `MONGODB_URI`.

## 4. Safety rules

One guard module holds these rules. Every write or drop on a user-visible database uses it, and it is tested first.

1. Test restores write only to databases named `^rr_tmp_[a-f0-9]{24}$` (the 24 characters are the report ID). Only those can be dropped automatically.
2. Creating the sample, "delete live orders" and Recover work only on `rr_demo_shop`, and only if it holds our marker (collection `rr_sample_marker`). If a database with that name exists without the marker, refuse to touch it. Every other database is only read.
3. Remove temporary databases in a `finally` block. At startup clear leftovers, but only those whose name matches a report in our own records; another program may own the rest.
4. One operation per database at a time. A second request gets 409.
5. Never accept a file path from the user. Paths are built from backup IDs.

Also:
- The server listens on 127.0.0.1 only and rejects requests whose `Origin` is not the app, because there is no login.
- Users choose a database from the connected server. No connection strings or passwords are stored. Hide system databases, the app's own database (`restoreready`) and `rr_tmp_` ones.
- Reports never contain document contents, only IDs.
- The app's own records in `restoreready` are written through Mongoose models only.

## 5. Behaviour

### Register
Name, owner, database, and three targets: maximum backup age (hours), maximum restore time (seconds), how often to test (days). Targets can be edited. Removing an entry deletes its records and backup files, never the real database.

### Back up
- Refuse over 200,000 documents or 500 MB of data.
- Read each collection sorted by `_id` with `raw: true`. Hash the raw bytes, then deserialize with `promoteValues: false` (otherwise a double 5.0 silently becomes the integer 5) and `bsonRegExp: true`, and write one canonical Extended JSON line. Stream; do not hold everything in memory.
- Folder `.data/backups/<backupId>/`: a gzipped backup file (documents and index definitions) and a separate gzipped fingerprint file (`collection`, `id`, `fingerprint`; `id` is the canonical Extended JSON of `_id`). SHA-256 checksums of both files are saved in the backup's record.
- Views, time-series, capped and validated collections, and any other collection with special options, are skipped and listed by name with the reason.
- The sample's marker collection is ignored by backup, compare and Recover.
- Keep the newest 5 real backups per database, plus the newest recoverable one if it is older. Damaged copies do not count towards the 5.

### Test restore: six checks
A test passes only if all six pass:
- **file**: both checksums still match
- **records**: nothing missing, extra or changed
- **indexes**: same names, keys and options (ignore the internal version `v`)
- **coverage**: nothing was skipped. Strict: a database with skipped collections cannot pass
- **backup age**: test start minus backup start is within the limit
- **restore time**: loading documents plus building indexes, not comparing, is within the limit

Rules:
- If the file is damaged, restore every complete readable line, because "320 orders missing" is more useful than "file damaged".
- If the fingerprint file is damaged, records cannot be proven, so that check fails and says why.
- Compare documents **before** building indexes: an expiry index would delete old documents and cause false results.
- An index that cannot be built fails the indexes check; it does not crash the test.
- An empty database gives "Nothing to prove", never a pass.
- Reports keep counts per collection and the first 20 document IDs of each kind of difference.

### Database status (first match wins)
Ignore tests of damaged copies, tests cut short by an app restart, and "Nothing to prove" results.
1. **Never tested**: no finished test
2. **Failing**: the latest test failed, or stopped with an error
3. **Overdue**: the last passing test is older than the test interval, or the newest backup is older than its limit. Exactly on the limit is not overdue
4. **Ready**

### Recover (sample shop only)
- Allowed for any backup whose latest test passed file, records, indexes and coverage. If backup age or restore time failed, allow it with a clear warning. Damaged copies fail file and records, so they are never allowed.
- A dialog says exactly what will change and that newer changes are lost.
- Check the checksums again before touching live data. Then replace the sample's collections with the backup, compare, build indexes and report the result.

### Sample shop
- Created by a button, using a fixed random seed: 50,000 orders, 2,000 customers, 200 products, with varied field types and indexes. The marker is written first.
- "Delete live orders" removes all orders, after a confirmation dialog.
- "Make a damaged copy" copies a sample backup with 320 whole orders removed and the original checksums kept, so the file check fails and exactly 320 orders are missing.

### Jobs
Backup, test and Recover all return 202 with an ID, and the page polls. The lock is in memory. At startup and after every reconnection to MongoDB, before the API answers, records still marked running without a live job become "interrupted" and their partial files are removed.

## 6. API

Errors always look like `{ error: { code, message } }`, with messages users can act on.

| Route | Purpose |
|---|---|
| GET /api/health | Server and database state |
| GET /api/server-databases | Databases that can be registered |
| GET, POST /api/databases | List with status, register |
| GET, PATCH, DELETE /api/databases/:id | Details with history, edit targets, remove |
| POST /api/databases/:id/backups | Start a backup (202) |
| GET /api/backups/:id | Backup progress |
| POST /api/backups/:id/tests | Start a test restore (202, report ID) |
| POST /api/backups/:id/recover | Start Recover (202, report ID) |
| POST /api/backups/:id/damaged-copy | Sample only |
| GET /api/reports/:id | One report. 400 invalid ID, 404 not found |
| POST /api/sample, DELETE /api/sample/orders | Create the sample, or reset it (409 unless `reset: true` is sent); delete live orders |

Data models: `Database`, `Backup`, `Report` (`kind` is `test` or `recovery`).

## 7. Screens

1. **Dashboard**: riskiest databases first.
2. **Database page**: actions and history.
3. **Report page**: one large verdict, how many documents match, the four steps of the proof, the six checks, then details.

```
  Recoverable in 14 seconds.
  All 52,200 documents match, including 50,000 orders.
  -----------------------------------------------------
  [pass] File          Checksum matches
  [pass] Records       0 missing, 0 extra, 0 changed
  [pass] Indexes       ...
```

Other verdicts: "320 orders are missing"; "All data recovered, but too slowly" (still marked failed); "Nothing to prove".

Coloured tiles on black: blue holds the subject of a page, red a failure. System fonts only, so nothing is loaded from the internet.

The report page shows the proof as four connected steps: backup file, temporary database (or sample shop), comparison, verdict. While a job runs, the steps have no results. A ribbon shows how many documents came back the same. Neither may show a match that was not proven.

Include loading, empty and error states, keyboard use, status that does not rely on colour, no movement if the user prefers reduced motion, and a layout that works at 360px.

## 8. Tests

- Guard: unsafe names, missing marker. Fingerprints: changed field, field order, integer 5 against double 5.0, number-like field names, Extended JSON look-alikes.
- Backup and restore: every common MongoDB type survives, empty collections, a cut-off file.
- Test restores: live data never changes, temporary databases are removed even after an error, 409 on a second operation.
- Whole story: back up, test, delete, recover, all orders back; damaged copy reports exactly 320 missing.
- Local MongoDB failure gives the friendly advice.
- Client: a few tests for the verdict, statuses and errors, plus browser checks at desktop and 360px.
- Tests use their own databases and never the real sample or app database.
