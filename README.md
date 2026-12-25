# RestoreReady

**A backup counts only after it has been restored and compared.**

RestoreReady proves that a MongoDB backup works. It restores the backup into a temporary database, compares every document with what was backed up, and says in one sentence whether your data can come back.

## Try it in the browser

**[Open the live demo](https://harshithsakhamuri.github.io/RestoreReady/)**: nothing to install, about 2 minutes. A bar at the top says which button comes next.

These are the app's real pages, with a small stand-in for the server that keeps made-up data in the memory of the browser tab. The comparison, the checks and the verdict are the server's own code, so the 320 missing orders are really found, not just displayed. There is no MongoDB behind it: it shows how the app works, and the [tests](#run-the-tests) show that it works with MongoDB. A reload starts again.

To run the demo on your own computer: `npm install`, then `npm run demo`, then open http://localhost:5174.

## Watch the video

https://github.com/user-attachments/assets/2cd54689-6be9-4565-afcc-06fbd98569d0

Bitsy, a little database, shows the problem and the whole app in 4 minutes, with sound and subtitles. If the player does not appear, **[download the video](docs/restoreready-demo.mp4?raw=true)** (MP4, 9.7 MB).

## The problem

Teams often find out that a backup is broken only after the original data is gone. "The backup job finished" does not say that the data can come back.

RestoreReady answers two questions: can this backup be restored, and is every document still the same?

## Features

- **Back up** a MongoDB database, with a fingerprint of every document.
- **Test a backup** by restoring it into a temporary database and comparing every document and index. The temporary database is removed afterwards, even if the test goes wrong.
- **Read a clear report**: one sentence as the verdict, such as "320 orders are missing", then the checks, the counts for each collection and the first 20 affected IDs.
- **See what needs attention**: databases that fail or were never tested come first.
- **Try it safely** with a sample shop of 50,000 orders. Damage a backup, delete the live orders, then recover them.

| A good backup | A damaged copy |
|---|---|
| ![Report: recoverable in 3 seconds, all 52,200 documents match](docs/images/report-passed.jpg) | ![Report: 320 orders are missing, 4 of 6 checks passed](docs/images/report-damaged.jpg) |

| The dashboard | Before a recovery |
|---|---|
| ![Dashboard: one database is failing, one was never tested and one is ready](docs/images/dashboard.jpg) | ![Dialog that says what a recovery replaces and what it leaves alone](docs/images/recover-dialog.jpg) |

## Start the app

You need [Node.js](https://nodejs.org) 22.12 or newer. Download or clone this repository, then run this in its folder:

```bash
npm install
npm run dev
```

Open http://localhost:5173. The app uses the ports 5173 and 4000, so both must be free.

### Which MongoDB it uses

**Automatic.** Without any settings, the app starts its own local MongoDB 9.0.9. The first start downloads about 1 GB, and the page tells you that it is still connecting. The data is kept in the folder `.data`.

**Your own.** Copy `.env.example` to `.env`, set `MONGODB_URI` to your server and start the app again. The user in that address must be allowed to create and drop databases. Remove the line `TEST_MONGODB_URI` unless you have a second server for the tests.

> **If Windows blocks the automatic MongoDB:** Windows 11 has a safety feature called Smart App Control. It can block programs that have no digital signature, and MongoDB's server program is one of them. The page then says that the local MongoDB could not start. The solution is to use your own MongoDB, for example one inside WSL, through `MONGODB_URI`.
>
> On the Windows 11 PC used for development, MongoDB 9.0.9 started but 8.0.15 was blocked. Other PCs may behave differently.

## Try it with MongoDB

The same story as in the [live demo](#try-it-in-the-browser), with real backup files and a real MongoDB. To see it first, [watch the video](#watch-the-video) or [download it](docs/restoreready-demo.mp4?raw=true).

| | Do this | You should see |
|---|---|---|
| 1 | Choose **Create sample shop**, then open **Sample shop** | The status "Never tested" |
| 2 | Choose **Back up now** | A backup with 52,200 documents |
| 3 | Choose **Test restore** | "Recoverable in … seconds. All 52,200 documents match, including 50,000 orders." |
| 4 | Go back and choose **Make a damaged copy** | A second backup, marked as a damaged copy |
| 5 | Choose **Test restore** on the damaged copy | "320 orders are missing." |
| 6 | Go back, choose **Delete live orders** and confirm | "Deleted 50,000 orders." |
| 7 | Choose **Recover** on the good backup and confirm | "Recovered. All 52,200 documents match." |

## How a test works

1. **Back up.** The app reads every document as the raw bytes that MongoDB sends and calculates a SHA-256 fingerprint from them. The documents and the index definitions go into one compressed file, the fingerprints into another. Both files get a checksum.
2. **Restore.** The backup is restored into a new, temporary database.
3. **Compare.** Every restored document is read back and gets a new fingerprint. A missing, extra or changed document is found by its ID. Even a changed field order, or a number stored as a different type, counts as a change.
4. **Clean up.** The temporary database is removed.

A test passes only if all six checks pass:

| Check | It passes if |
|---|---|
| File | both backup files still match their checksums |
| Records | no document is missing, extra or changed |
| Indexes | all indexes have the same names, keys and options |
| Coverage | no collection had to be left out |
| Backup age | the backup was not older than your limit |
| Restore time | the restore did not take longer than your limit |

A backup without documents gives "Nothing to prove", never a pass.

## Architecture

```mermaid
flowchart LR
    page["Page in the browser<br>React"] -->|"/api"| server["Server<br>Express"]
    server <-->|writes and checks| files["Backup files<br>.data/backups"]
    subgraph mongo["MongoDB"]
        yours[("Your databases")]
        temp[("rr_tmp_...<br>temporary")]
        shop[("rr_demo_shop<br>sample shop")]
        own[("restoreready<br>backups and reports")]
    end
    server -->|only reads| yours
    server -->|restores and compares| temp
    server -->|sample actions, Recover| shop
    server -->|its own records| own
```

Backups, tests and recoveries run in the background. The server answers at once, and the page asks for the result until it is there.

| Part | Technology |
|---|---|
| Page | React 19, React Router 7, Vite 8, plain CSS |
| Server | Node.js, Express 5, Mongoose 9 |
| Tests | Node's test runner, Supertest, Vitest, Testing Library |

Everything is written in plain JavaScript.

```text
client/src/pages        dashboard, database page, report page
client/src/components   the parts of these pages
client/demo             the browser demo and its stand-in for the server
server/src/routes       the API
server/src/services     back up, restore, compare, verdict, status
server/src/safety       the rules about what may be changed
docs/design.md          decisions, rules and the list of API routes
```

## What it can change

RestoreReady only reads your databases. It can write to three places:

- temporary databases named `rr_tmp_` plus the ID of the report
- the sample shop `rr_demo_shop`, and only if it contains the app's own marker
- its own records, in the database `restoreready`

One module, [`guard.js`](server/src/safety/guard.js), is the only way to get the first two for writing. Recover works only for the sample shop, so no click can overwrite a real database.

There is no login, so the server listens only on your own computer and refuses requests from other websites. Reports contain document IDs, never contents. Connection addresses stay in `.env`, which Git ignores.

## Run the tests

```bash
npm test
```

This runs 220 server tests and 56 page tests, 5 of them for the browser demo. One of them plays the whole demo: back up, test, delete, recover, and find exactly 320 missing orders.

The tests never touch the MongoDB in `MONGODB_URI`. They start temporary ones, or use the server in `TEST_MONGODB_URI` if you set it. They refuse to run on a server that holds the app's records.

`npm run build` checks that the page can be built.

### Tried on public data

RestoreReady was also run on nine public sample databases from MongoDB, on a temporary server. MongoDB's own hash (`dbHash`) was used as a second opinion for every collection.

| Database | Documents | Result |
|---|---:|---|
| Movies (`sample_mflix`) | 67,661 | Passed |
| Restaurants | 25,554 | Passed |
| Shipwrecks (`sample_geospatial`) | 11,095 | Passed |
| Weather | 10,000 | Passed |
| Airbnb listings | 5,555 | Passed |
| Store sales (`sample_supplies`) | 5,000 | Passed |
| Bank customers (`sample_analytics`) | 3,992 | Passed |
| Planets (`sample_guides`) | 8 | Passed |
| Training data (`sample_training`) | 296,502 | Refused: over the limit of 200,000 |
| The same without its largest collection | 196,502 | Failed: 83 changed documents, a false alarm |

- In the eight that passed, every collection had the same hash in the original and in the restored copy.
- The false alarm comes from the value NaN ("not a number"). It can be stored with different hidden bits, and JSON does not keep them. The restored values are still NaN, but no longer the same bytes. The hash differed for that collection too.
- Documents changed on purpose in the restored copies were all found, at least one for each database. The originals never changed.

It was also run three times on a generated shop of about 65,000 documents while another program made thousands of changes. Every backup and test finished and passed, the other program had no errors, and its speed stayed about the same.

## Limitations

Each of these is a choice. The rule behind them: do one thing, proving a backup, and never say "passed" without proof.

| Limitation | Why it is like this |
|---|---|
| **Small databases only:** up to 200,000 documents or 500 MB. | The fingerprints of every document are held in memory to compare them. A fixed limit gives a clear message instead of a computer that runs out of memory. Larger databases would need a comparison in sorted parts. |
| **Not a snapshot:** documents are read one after another. If the database changes meanwhile, two related documents can come from different moments, such as both sides of a money transfer. The test still passes, because it compares with the backup, not with the live database. | A true snapshot needs a MongoDB replica set, and many small installations are a single server. This way the app works with both. Back up in a quiet moment if it matters. |
| **Some collections are left out:** views, time-series, capped and validated collections, and others with special options. | Each kind needs its own way to be restored exactly. Until that exists, the app lists them by name and fails the test, because a silent gap would be worse. |
| **Restore times differ** between computers. | The time is measured, not estimated, so it is true for the computer that ran the test. Run the test where you would really restore. |
| **Backups stay on the same computer.** | Sending them away would need cloud accounts and stored passwords, a large risk for an app without a login. Copy the folder `.data/backups` to another place to survive a broken disk. |
| **A few unusual documents fail although the backup is fine.** Examples: number-like field names in an unusual order, fields that look like MongoDB's own JSON format, and NaN values with unusual hidden bits. | Backups are stored as JSON, which people can read but which cannot hold these exactly. The comparison stays strict on purpose: a false alarm costs a few minutes, a false pass can cost the data. |
| **One copy of the app for each MongoDB server.** A second copy would mark the jobs of the first as interrupted. | It is a tool for one person on one computer, so the lock is kept in memory. Sharing it between copies would add work and new ways to fail. |
| **No schedule:** the app says that a test is overdue, but you start it yourself. | A schedule works only while the app is running, and an app on a personal computer often is not. A visible "Overdue" is more honest than a schedule that silently did not run. |
| **Recover works only for the sample shop.** | Overwriting a real database by mistake would cause the very loss this app is meant to prevent. |

## My contribution

- **Product planning and design:** Defined the application's requirements, core functionality, recovery boundaries and safety constraints.
- **Technical decision-making:** Selected the approaches for data integrity verification, backup storage, database operations and background job handling, considering their practical trade-offs.
- **Development direction:** Planned implementation tasks, established expected behaviour and guided the development of the frontend, backend and supporting services.
- **AI-assisted development:** Used Claude and Code0 for implementation, debugging and integration, reviewing their outputs against the intended system behaviour.
- **Testing and verification:** Evaluated functionality through automated tests, randomised comparisons, API validation and checks of database safety restrictions.

## AI experience: Code0

Five tasks were done with Code0, an AI assistant for VS Code. Each one started with a written prompt and ended with tests.

| Task | What Code0 did | How it was checked |
|---|---|---|
| [Compare fingerprints](server/src/services/compareService.js) | Wrote the function that finds missing, extra and changed documents. Explained how ignoring a duplicate ID could give a false pass. | 10 tests written beforehand, then 50,000 random pairs of lists against a slow, simple version. Every answer was the same. |
| [Database status](server/src/services/calculateStatus.js) | Wrote the rules for Never tested, Failing, Overdue and Ready. | 8 tests written beforehand |
| [Report route](server/src/routes/reports.js) | Read the existing routes, then wrote and connected `GET /api/reports/:id`. | All tests, then unusual requests to the running app, such as a short ID and an unknown one. Each got a clear 400 or 404. |
| [Report summary](client/src/components/ReportSummary.jsx) | Wrote the React component with the verdict and the list of checks. | 7 tests of the component |
| [Dates in the future](server/src/services/calculateStatus.js) | Fixed a bug: a date in the future counted as fresh, so a database could wrongly be Ready. | 10 tests of this file, then all tests |

All five worked on the first try, and nothing in them was changed by hand. Code0 also said clearly when it had not run every test.

[CODE0_LOG.md](CODE0_LOG.md) has the full record: what was asked, what Code0 answered, who checked it and how. The screenshots are in [docs/code0](docs/code0).