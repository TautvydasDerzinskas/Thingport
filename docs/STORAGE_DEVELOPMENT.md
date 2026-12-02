# Model files and storage: development

How Thingport keeps a model's files: its plates, its supporting files and prepared print, its licence file and its
pictures, and how they get there through uploads, imports, the consume folder, copies and repairs. This page is for
working on that code. What people see is in [features/supporting-files.md](features/supporting-files.md).

This code is being rebuilt in small pull requests (the supporting-files rebuild). The page says what the code follows
**now**, not what's planned: each pull request that puts a rule in force adds it below, in the same pull request.

## Rules in force

- **One rule for names.** Every name that comes in goes through `normalizeFileName` (`files/names.ts`) before anything
  reads it: an upload, a file added to a model, an import, a zip entry, the consume folder, a partner's copy, a tool or
  Studio. A second file of a name is numbered by `numberedName`, which keeps a compound extension:
  `job (2).gcode.3mf`. A path segment keeps its 120-character cap and fits 240 bytes, cut before its extension
  (`cutName`). Pinned by `tests/files/names.test.ts` and `tests/files/namesAtUpload.test.ts`.
- **One table of file kinds.** What a file is comes from the kind table (`files/kinds.ts`, data in `kinds.json`):
  `kindOf` reads a normalised name, and `extensionsOf` gives a kind's extensions. The extension sets from before it
  are its `LEGACY` views, pinned to what each held. Outside it, a new `Set` or array literal opening with an extension, or
  a `.endsWith(".…")` test, fails `tests/files/kinds.test.ts` unless that file is listed there with its reason. `npm run kinds:sync` writes
  [features/file-kinds.md](features/file-kinds.md) from it, and Format checks the page.
- **What a file can do comes with it.** `capsOf` (`files/kinds.ts`) works out from a file's kind, name and role what
  the web app may offer of it: the 3D viewer, Open in slicer (only what Bridge's `isModelFile` opens, as an installed
  Bridge never updates), Studio, Customize, and how it shows in place (`view`: PDFs, raster pictures, Markdown, text
  and scripts, and tables; never an SVG or a web page). Every plate and file in the REST API carries it as `caps`, with its kind
  as `content_kind`: named apart from MCP's `kind` and Send to's `file_kind`, which say what a file is to its model. A
  partner's files carry the same, worked out by this instance from each name and the role the partner gave (the wire
  is unchanged), and the SDK's `relatedFiles` carry `contentKind` and `folder`. The
  web app reads `caps`; `legacyCaps` (`frontend/src/utils/fileCaps.ts`) stands in, frozen, for an older backend.
  Pinned by `tests/files/kinds.test.ts`, `tests/fileKindsPayload.test.ts`, `tests/mcpDescriptions.test.ts`,
  `tests/federationExplore.test.ts`, `frontend/src/utils/fileCaps.test.ts` and `frontend/src/sdk/userLibrary.test.ts`.
- **No list shows a save under way.** A `PrintFile` row still at `"pending"` is in no list of a model's files: the
  detail and its counts and size, `GET /print/:id/files`, MCP, the Generative filter and what partners are published.
  Pinned by `tests/fileKindsPayload.test.ts`, `tests/mcp.test.ts`, `tests/generativeFilter.test.ts` and
  `tests/federationCopy.test.ts`.
- **One rule for junk.** `isJunk` (`files/names.ts`) decides what a computer left among files. `/upload`, the zip
  listing, `/import/zip` (before its empty check and its job's total) and the consume folder drop it. Customize and the
  Generative filter go by it too, so a script named with a leading dot isn't one. Pinned by the cases table (A14, C14
  and Z14), `tests/upgradeCompat.test.ts`'s older Grab and `tests/generativeFilter.test.ts`.
- **Fs 1: only a missing file counts as missing.** Whether a plate's or a `PrintFile`'s file is there is asked through
  the file door (`modelFiles/storageFs.ts`): `fileState` answers file, missing or not-a-file, `openStored` opens one.
  Only ENOENT and ENOTDIR mean missing, and a folder isn't a file. Any other error (EIO, EACCES, ELOOP) stops the
  operation before it removes or records anything, save in the repair's sweep, which runs once the plates are in: there
  the row whose look failed stays, and the rest go on. It holds for downloads and the zip, copies, Send to, MCP's
  `get_model_file`, partners' downloads, Migrate's export, free paths, moves, a rename's look at the files it will move, the
  storage browser, the missing-files scan and the repair. A plate with a `sourcePath` is read there only. It doesn't hold yet for pictures and the files made
  from a model's files, an upload's temporary files, the prune, a profile plate's size before it's matched and a new
  plate's recorded size: `tests/modelFiles/door.test.ts` lists every `existsSync` left with the step that removes it, and
  fails on a new one, and on a door call site no test fails. Pinned by `tests/modelFiles/door.*.test.ts`,
  `tests/repairKeeps.test.ts` and the rename cases in `tests/api.test.ts`.
- **Fs 2: a download serves the file it opened.** A model's file is opened first; its row is read again by id, and the
  open handle is served only while the row still names that path (`utils/sendStored.ts`), else the answer is 404. Not its
  size: a file may be edited in place, and its row keeps the size it was saved with. It covers plates, supporting files,
  the prepared print, the zip, Send to's link and upload, MCP's `get_model_file` and partners' downloads; copies still
  read by path. A system that can't reopen a handle by a path (no `/proc/self/fd` or `/dev/fd`: a backend run natively
  on Windows) reads the file by its path just after the row check instead. Pinned by `tests/modelFiles/serveByHandle.test.ts` and `tests/modelFiles/door.zip.test.ts`.
- **One delete.** Every way a model goes runs `removeModel` (`modelFiles/removeModel.ts`): the owner's delete, an
  admin's, the discard of a model that couldn't be made, and an account's tool models. It looks at the model's files
  first, and again under the model's row lock at any added since, so a disk error stops it with nothing removed; takes
  its rows down in one transaction under that lock, so a failure leaves the model whole; then removes every file and
  picture they named, in its folder and the old shared ones. A file it can't remove is logged and left; a picture is
  still removed quietly, as pictures aren't under these rules yet. Pinned by `tests/modelFiles/removeModel.test.ts`.
- **A tool's plate owns no file.** A plate with a `sourcePath` reads the tool's file there and only there; nothing places,
  moves or removes a file at its `storagePath`. Pinned by the tool cases in `tests/modelFiles/door.services.test.ts` and
  `removeModel.test.ts`.

- **Lane 1: one writer per model.** A model's plates, supporting files, prepared print, `LICENSE.txt`, pictures
  (gallery, plate thumbnails, description pictures, the pictures folder's path) and what's read from its files (a 3MF's
  format, the quality check, a plate's recorded hash) change only in a turn of that model's lane (`modelFiles/lane.ts`): `withModel` runs one turn per model at a time, first in, first
  out, and `withModels` takes several models in sorted order, so two turns never wait on each other. Nothing else
  changes those rows or files during a turn, so a writer reads, decides and writes without checking again. Each such
  writer takes the `Lane` as its first argument and calls `assertLane` first; one that callers outside a turn use also
  has a form that takes its own turn (`addPlatesToPrint` and `addPlatesIn`, `saveFileFromTemp` and
  `saveFileFromTempIn`; `inTurnOf` joins the caller's turn when it's handed one). Moving a model's files after a change
  to what its paths are built from (`relocatePrint`) is a turn too, for every trigger, and reads the model and plates
  again in it, so the files follow the change saved last. Picture writers take short turns: one per picture added, per
  gallery transaction, per thumbnail. The one delete is a turn of its model; a merge is one turn holding every model it
  takes (`withModels`), its long transaction off the storage lock; a copy sets the source's files aside in the source's
  turn and builds the copy from them outside it; a repair looks and swaps in one turn and fetches the pictures after;
  clean-up takes one model per turn; the file reuse backfill records each file in a short turn, after its swap's storage
  lock; Migrate's merge inserts models nothing knows yet in `bulkImport`. A card render is placed in a short turn too; 3D, slicer and build-plate previews, which have no rows, are
  placed under the storage lock, reading their folder in it, as moves of the folder are. Pinned by `tests/modelFiles/lane.test.ts`, `laneWriters.test.ts`, the plate cases in
  `tests/api.test.ts`, `lanePictures.test.ts`, and `laneMutation.test.ts`, where the same scenarios go wrong with the
  lane taken out.
- **Lane 2: no nesting.** A lane call inside an open turn throws `LaneNestingError`, for the same model or another:
  code in a turn hands its lane to the writers it calls. Pinned by `lane.test.ts`.
- **Lane 3: work a turn starts runs outside it.** What a turn starts without waiting for it goes through
  `lane.afterCommit` (after the turn, whether it succeeded or not) or `startDetached`, and the schedulers a turn reaches
  start their work with `outsideLanes` or `startDetached`: the render queue, the profile and licence fills and their
  timers, and the AI queues. Code that runs in turns (`printCreation.ts`, `printFileService.ts`, `licenseFile.ts`) has
  no `void` call, and every module's timers are counted, so a new one is a reviewed change. Pinned by `lane.test.ts` and
  `laneArchitecture.test.ts`.
- **Lane 5: whose it is, before the lane.** An entry point checks the model is the caller's before it queues for the
  model's lane. **Lane 6:** a turn that throws frees its models.
- **Lane 7: lanes first, then the storage lock.** A lane call inside `withStorageLock` throws `LaneNestingError`; a turn
  may take the storage lock. Pinned by `lane.test.ts`.
- **The write guard.** A write the app makes (a request, detached work, boot work) to `Plate`, `PrintFile`,
  `PreviewImage` or `DescriptionImage`, or to a model's paths or rows through `Print`, outside a turn or `bulkImport`
  throws under tests and is logged elsewhere (`modelFiles/writeGuard.ts`, a Prisma middleware on every client). It
  watches the rows, not what caused them; a test seeding rows itself isn't checked. `regression/run.sh` fails on a
  guard line in the backend's log. Pinned by `tests/modelFiles/writeGuard.test.ts` and the whole suite under it.
- **A stop lets turns and requests under way finish.** On `SIGTERM` or `SIGINT` the server stops taking requests, a
  partner's long poll is answered at once, turns asked for after are refused with a 503 (`closeLanes`), and turns and
  requests under way get `SHUTDOWN_GRACE_MS` (8000 by default, under Docker's 10 s; an invalid value falls back to it)
  to finish before the connections are cut. Migrate's `bulkImport` and detached work aren't waited for: a stop cuts
  them, and the next start settles what they left (PR 21). Pinned by `tests/lifecycle.test.ts`.
- **Who writes a model's file tables is listed.** Every module that writes `Plate`, `PrintFile`, `PreviewImage` or
  `DescriptionImage` rows is in `tests/modelFiles/laneArchitecture.test.ts` with its reason; the list only shrinks.
- **What's read from a file is kept only for that file (Fs 3).** A 3MF's format is read before any turn and kept only
  while the file is still the one read (size and modified time); a page asking for it doesn't wait on the model, as its
  keep is queued while the model is busy. A profile match's hashes are recorded the same way. Pinned by `lanePictures.test.ts` and the profile
  cases in `tests/imports.test.ts`.
- **An edit that saved answers success.** The files' move after an edit is logged when it fails; saving the edit again
  moves them. Pinned by `lanePictures.test.ts`.
- **A database switch waits for no turn.** `testAndSwitchDatabase` is refused while a turn is open. Pinned by
  `tests/importGuards.test.ts`.
- **Journal 1: files first, rows last.** A supporting file, prepared print or script saved onto a model is in place
  before the one transaction that writes its row (`saveFileFromTemp`, through `modelFiles/journal.ts`): no row is ever
  at the `"pending"` placeholder, and none names a file that isn't there. Plates, moves, removals and new models come
  in PR 18 and PR 20.
- **Journal 2 and 3: written before, decided by one row.** Each such save has one `ModelOperation` row. It lists every
  place the file may go before storage changes, and the commit flips it from RUNNING to COMMITTED in the transaction
  that writes the rows, or rolls back.
- **Journal 4: a lost answer is settled, never guessed.** A commit whose answer went unread flips the row to ABORTED
  under a 5 s lock timeout: one row changed, the placement is taken back; none, the status says what to finish;
  a timeout is unknown, answered 503, and the model's next turn settles it first (Lane 8).
- **Journal 5 and 8: removals after the commit, by identity.** A replaced prepared print's file is removed after the
  commit, only while it's still the file journalled (size and nanosecond mtime); one that isn't is left, logged and
  counted in System health (`mismatched_files`). A placement that's taken back removes only its own file, the same way.
- **Journal 6: a repeated key replays.** An operation's `clientKey` answers a repeat with what the first did once it
  committed, 409 while it's still under way here, and runs again after an abort.
- **Journal 7 and 9.** The staged file and the destination folder are synced before the commit; a settled operation
  without a key is deleted once it's finished, a keyed one after 7 days.
- **Settled at start-up.** Before the server listens, `reconcileAtBoot` settles other boots' RUNNING operations,
  finishes committed ones' removals, deletes develop's leftover `"pending"` rows, and clears other boots' staging; what
  it can't settle shows in System health (`unsettled_operations`).
- **Staging 1, 2 and 4.** Uploads, imports, zip entries, consume, copies, partners' copies, MCP, OwlCAD and Studio
  stage their files on the storage disk (`modelFiles/staging.ts`, `STORAGE/.staging/<boot>/`), so placing one is a
  rename: across disks (EXDEV) it's copied to a journalled name beside its place, synced, then renamed. A boot's
  folder goes at the next start. Nothing that lists models' files looks inside `.staging` or `.migrate`, and only
  files not bound for storage use the system's temp folder.

Journal 1 to 9 and Staging 1, 2 and 4 are pinned by `tests/modelFiles/journal.test.ts`, `staging.test.ts`, and the
supporting-file and sharing cases in `tests/fileReuseKinds.test.ts`.

Lane 4 (no network and no long file work in a turn) holds for pictures: they're decoded and encoded before their turn,
which only writes, renames and records. The one exception is cover recovery (`resumeCoverWork`), which encodes the
picture it picks inside its turn. It holds for supporting files saved on their own (`saveFileFromTemp` stages before
the turn); those saved inside another writer's turn (an add of several files, a new model's scripts) are staged in it.
Known exceptions elsewhere, until PR 18 and PR 20 stage them first: a plate's turn still places its file (a link, or a
copy across disks), hashes it for the shared-copy setting, and reads a 3MF for its format, thumbnail and print facts; a copy's source turn sets its files aside by clone, or by copy where the disk can't clone; a
repair's turn places the downloaded files. `assertNoLane` already stops downloads (`import/download.ts`),
requests to partners (`federationFetch`) and worker starts (previews, adapting, 3MF checks, Studio) in a turn: it throws
under tests and logs elsewhere, and a turn held over 10 s is logged.

A rule goes here only in the pull request whose code follows it everywhere it applies, with the test that pins it.
Reviewers, CodeRabbit included, judge a change's rule conformance against this list only: a rule that isn't here isn't
in force yet, so code that doesn't follow it isn't a finding for that rule. Anything else wrong with the change, a
regression or a bug in what it does, is a finding as usual.

## How it works today

- **Where files live.** Everything is under `FILE_STORAGE`, in folders rendered from the admin's storage template
  (`storageTemplateRules.ts`), so the library stays browsable on disk. A model's rows:
  - `Plate`: its model files;
  - `PrintFile`: supporting files, the prepared print and `LICENSE.txt` (roles `SUPPORTING`, `PREPARED`, `LICENSE`);
  - `PreviewImage`: its pictures, in the model's pictures folder. A model from before those folders keeps its pictures
    in the shared `previews` folder until the storage move reaches it, and `assetPath` (`modelAssets.ts`) reads a
    picture from there while it hasn't moved.

  `Plate` and `PrintFile` rows each keep a `storagePath`, unique within its table. A picture has none: its file is
  named after its row's id, and its row is unique by model and position.

- **One process.** One backend process writes storage. Its worker threads (previews, adapting, Studio) never touch the
  database. Migrate's `pg_restore` writes only its staging database, and its `pg_dump` (the export another instance
  pulls) only reads the live one. In-process coordination is therefore enough.
- **The storage lock.** `utils/storageLock.ts` is one process-wide promise chain, and it isn't reentrant: code holding
  it must not take it again.
  - It guards checks followed by renames, at 23 call sites in 13 files: placing files, moving a model's files when its
    folder changes (`printService.moveAllStored`), merges, deleting a model (`removeModel`, until its rows are gone
    and its files' removal has been tried), removing a plate (`printCreation.removePlate`, from settling its move
    through trying to remove its file), taking back a rolled-back first thumbnail (`previewImageService.settleThumb`),
    the licence file, and GLB, slicer and build-plate previews. It's taken inside a model's turn, never the other way
    round (Lane 7).
    A plate's or `PrintFile`'s move (`moveStored`) whose save failed with its outcome unread is settled under it
    (`printService.settleMove`). Settling never changes a row: it puts the file where the row says, so a row read before
    it stays right, and only the file's place on disk waits for it. A move, removal or rename reads the rows to know
    which records it acts on, then settles those before it looks at or moves their files, and reads them again for the
    change it makes. A model's delete and a plate's removal do the same, under the lock from that first read through
    their commit and their attempts to remove the files their rows named: a move queued behind one, holding a row it
    read before, then finds each file that was removed gone, rather than moving it away and back once its own save
    fails. A file whose removal fails is logged and left where it is, and a move queued behind can still find it. Each
    move settles again as it lists its file under the lock, which catches one recorded while that move waited. The file
    goes back while its row still names the old place, only while it's still the one the move put there (by the size and
    modified time its look before the rename found), and waits (409) while something else holds the old place; a row
    that names neither place logs a warning and leaves the file where it is. A move whose save failed and whose file
    won't go back is recorded the same way, so the record's next move brings it back first. Until then no other record
    is given the place it went, when a place is picked or as a move lists. A picture folder's move (`relocateAssets`)
    records nothing to settle: when saving `assetsPath` fails, the pictures are put back, and one that won't go back is
    logged and stays where it went.
  - A plate's file placed by a creation whose transaction failed is taken back under it
    (`printCreation.takeBackPlacedPlate`): outright when the transaction never reached its commit, else only once a
    locked read finds no plate naming its path and it's still the file placed, by size and modified time.
  - Some call sites also do database work inside it, such as merge's transaction, a model's delete, a plate's removal
    and the licence sync. A caller queuing for it reaches the checkpoint `lock:storage`, with the key it gives (a
    model's delete and a plate's removal give the model's id).
  - Besides the model's lane, the one per-model lock is `perModel` (one copy per user and original,
    `modelCopyService.ts`). A rename holds its model's turn from its name
    commit through its file moves, and a plate's removal, a reorder and an upload's older-server lookup each take a
    turn, so none of them reads or moves a file while a rename moves it. A caller queuing for a turn reaches the
    checkpoint `lock:lane`, with the model's id.
  - Two Postgres advisory locks last only to their transaction's commit: `lockPlateList` (`printCreation.ts`), taken
    by a plate's append, removal and reorder and by a rename's name commit, and `lockPreviewGallery`
    (`previewImageService.ts`) for the gallery's positions, cover recovery and the thumbnails written in a
    transaction. Every writer of those rows is in a turn now, so they're never contended; they stay as a second line
    until the journal (PR 19). Repair's swap (`replaceModelPlates`, `modelFilesReplace.ts`) replaces a model's plates in the repair's
    turn, so no append or reorder runs between its steps.
- **Pictures and the lock.** Thumbnails, gallery photos and description images are written in turns of their model's
  lane, as a folder move is, so neither runs during the other; so is a card render's placement. 3D, slicer and
  build-plate previews are placed under the storage lock.
- **Claim order.**
  - A plate's file is placed first, as a hard link or else a copy, and its row is created after (`printCreation.ts`).
  - A `PrintFile`'s file is placed first, through the journal, and its row is written after (Journal 1).
- **Temporary files** bound for storage are staged on its disk (Staging 1); download zips for a browser and files
  published out to a site use the system's temp folder.
- **Repair** (`modelFilesReplace.ts`) replaces the model's plates. It looks at every file of the model first, in one
  storage-lock turn, so a disk error stops it with nothing removed. After the swap it drops only the rows whose files
  are gone, in a second turn where a row whose look fails stays and is logged. The prepared print stays when its file is
  there, and `LICENSE.txt` is written again.
- **Prepared print.** Saving a `PREPARED` file replaces the model's prepared print, so of two sliced files saved
  together only the last is kept.
- **A tool's plates.** A plate with a `sourcePath` reads a tool's file, under `storage/tools/<tool>/<version>/`
  (`toolsService.ts`): one file for every user's copy of the tool's model.
- **Stops and crashes.** A stop lets turns under way finish within `SHUTDOWN_GRACE_MS` (`lifecycle.ts`). What a crash,
  or a turn the grace cut, left of a supporting file's save is settled at the next start (`reconcileAtBoot`); plates,
  moves, removals and new models aren't journalled yet (PR 18, PR 20).

## How to write a storage test

The harness is in `backend/tests/harness/`; `harness.test.ts` and `kit.test.ts` show it at work.

1. Make users and models with `useStorageKit(app)`, so they're in the test's scope and their bytes are distinct.
2. Make disk errors with `faults.at("<fileState|open|opened>:<site>", nth, code)`. Never spy on `node:fs` for a call
   the door makes. A new call site gets its name in `STORAGE_SITES` and a test that fails it: `door.test.ts` checks.
3. Reach a moment in between with `pauseAt`, `kit.start` and `reachedBy`, change the disk or the rows, then `release`.
   No timers or polls.
4. Check the scenario happened (`reached`, `hits`), then the end state with `checkLibraryInvariants(kit.scope())`. A
   fault, pause or `reached` never met fails the test when it ends.
5. Previews stay off in storage suites (the kit turns them off), as nothing yet waits for them.
6. Don't park inside `withStorageLock` and then wait on anything that takes it: `path.taken` runs inside it during
   licence syncs and moves, and so do the repair's look and sweep.
7. Rows written by hand aren't for the invariants.

## The cases table

`backend/tests/intake/cases.ts` holds what every way in makes of the same files today: uploads, MCP, the consume
folder, files added to a model, a site's page, links, zip links, repairs and copies, each fed the same shapes of files
(model files, documents, a script, CAD sources, sliced files, pictures, zips, a glTF scene, a licence, system files).
`cases.test.ts` runs each cell through its real way in and checks all of what it made: every model, each file's role
and folder, the photos, and what was refused or left out. The browser's own planning of folder uploads, picks and zips
is in `frontend/src/utils/uploadTree.test.ts`.

- **A pull request that changes how files become models** writes its cells' new `today` in the same pull request and
  takes its step off their `changes`. `INTAKE_RECORD=<file>` writes what every cell makes, to look over before it goes
  in. Any other cell that fails is a change the pull request didn't mean.
- **A cell pins what the code does, faults included.** A wrong `today` is fixed in the code, by the step its `changes`
  names, never in the table alone.
- **A finding about a case no cell covers** becomes a new cell first, pinning today's outcome. What it should become is
  the maintainer's call.

## Reviews

Each review round goes in this order, with one push for the whole round:

1. Push every fix.
2. Reply on every thread, declined ones too, naming the commit or the reason, then resolve it. Past 100 threads, page
   through them. CodeRabbit doesn't answer thread replies (`chat.auto_reply` is off), so none of this starts a review.
3. Post one pull-request comment answering the findings that are only in the review's body.
4. Comment `@coderabbitai review`. Pushes aren't reviewed on their own (`auto_incremental_review` is off), and rounds are
   at least 30 minutes apart, since CodeRabbit allows 2 reviews an hour.

The review checks each fix in the new diff, so a case a fix missed comes back as an ordinary finding of that round.
Mention `@coderabbitai` only to ask it something.

- **Nitpicks only** means the latest review raises no comment labelled Critical, Major or Minor. Trivial and nitpick
  items never block: fix them if it's cheap, otherwise answer them.
- **Merging:**
  - Once an incremental review is nitpicks only, ask for `@coderabbitai full review` once. Fix its findings in
    incremental rounds; there's never a second full review.
  - Before merging, list every thread. Answer each one whose last comment is CodeRabbit's and newer than ours.
  - Merge when a later review is nitpicks only and every check is green.
- **A Minor class that's declined** goes into the list below, with the test that pins it, so it doesn't come back from
  the next review's body.

### Standard replies

- "Pre-existing and out of scope: fixed in the step that `<does it>` / tracked in #n."
- "Moved verbatim, with no change in behaviour."
- "Outside the cases table: added as a row for the owner to decide."
- "Not in force yet: `docs/STORAGE_DEVELOPMENT.md` lists the rules this code follows."

### Declined, don't raise

| Finding class                                                 | Why it's declined                                                                                                                                                   | The test that pins it                                                                                         |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| The write guard should check the turn holds the written model | Each core writer calls `assertLane` with the model it writes, which is where a wrong turn fails; resolving every guarded write's model would cost a query per write | `tests/modelFiles/lane.test.ts`, "refuses a writer handed a lane that has ended, or that holds another model" |
