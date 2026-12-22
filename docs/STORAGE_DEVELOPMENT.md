# Model files and storage: development

How Thingport keeps a model's files: its plates, its supporting files and prepared print, its licence file and its
pictures, and how they get there through uploads, imports, the consume folder, copies and repairs. This page is for
working on that code. What people see is in [features/supporting-files.md](features/supporting-files.md).

The page says what the code follows **now**, not what's planned: a pull request that puts a new rule in force adds it
below, in the same pull request, with the test that pins it.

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
  listing, an uploaded archive's listing, the upload plan, `/import/zip` (before its empty check and its job's total)
  and the consume folder drop it. Customize and the
  Generative filter go by it too, so a script named with a leading dot isn't one. Pinned by the cases table (A14, C14
  and Z14), `tests/upgradeCompat.test.ts`'s older Grab and `tests/generativeFilter.test.ts`.
- **One archive reader (D4-H).** An import opens a site's archive through `utils/archiveReader.ts`: a zip, or a tar
  plain or gzipped (`.tar`, `.tar.gz`, `.tgz`), told apart by its first bytes and held to the same caps: 20,000
  entries, and what it unpacks to in all (`ARCHIVE_MAX_UNPACKED`, or 32 times its own size where that's more; a tar
  counted as it's read, a zip by the sizes its entries declare). Only plain files and folders whose paths stay inside
  it are listed or read: a link, a device, an absolute path or `..` never is. A 7z or a rar isn't opened; it's kept as
  a file. An upload's or a link's archive it turns away is refused saying why, its list to pick from included: past
  the caps (413), or damaged or encrypted (400). Pinned by `tests/archiveReader.test.ts`,
  `tests/uploadArchive.test.ts`, `tests/intakeArchive.test.ts` and `tests/providers/thingiverse.contract.test.ts`
  ("opens a .tgz Thing File").
- **One planner (D4).** How one's own files become models is planned by `intake/plan.ts`, on their paths alone: one
  model, a model per folder (a folder holding a file that stands alone, the folders inside it with none joining it,
  the folders above it its category path, folders side by side never joined) or a model per file. Each model is then
  sorted and made as an upload is (`createUploadedModel`). `/import/zip` takes `mode`: a request without one makes one
  model (D4-F), and a job stored without one makes a model of each entry, as it did when stored. A plain link to a zip
  or tar makes one model of its files (`intake/archive.ts`), opening an archive that holds nothing but another.
  `POST /upload/plan` is the dry run: each mode's models and counts (a picture over the gallery's limit counted as a
  supporting file when the sizes come along), the mode a zip's shape proposes (D4-C), and whether to ask (D4-D).
  Pinned by `tests/intakePlan.test.ts`, the cases table (the Z cells and L zip), `tests/imports.test.ts` ("zip import",
  "the upload plan") and `tests/importWorker.test.ts`.
- **Uploads are planned on the server.** The browser never groups files or opens an archive: the web app sends a pick's
  or a folder's paths to `POST /upload/plan`, asks "Import as" only where they could split (D4-D), and sends a request
  per planned model, its `name` and each file's `folders` with it. It keeps no kind or extension set: the dry run names
  the files that make a model alone (`stand_alone`) and the archives it would open (`archives`). A zip or tar no model
  takes is read on the server (`POST /upload/archive`, `intake/uploadSessions.ts`): staged for its owner alone, listed
  with each mode's dry run, imported in the background as picked (a big one outlasts a request) and polled; one never
  imported is dropped after an hour, and boot staging takes what a restart leaves. A lone archive sent to `/upload` or
  MCP `upload_model` makes one model of its files, and `/upload`'s separate mode is planned per file, a .gltf taking its
  parts. Pinned by `tests/uploadArchive.test.ts`, `tests/imports.test.ts` ("names the files that make a model on their
  own"), the cases table (the `web-folders`, `web-files` and `upload-zip` cells, A11, C11 and C12),
  `frontend/src/components/uploads/uploadFlow.test.ts` and `frontend/src/utils/uploadTree.test.ts` ("is left to the
  server").
- **A site's other files are optional.** A provider only offers what a site lists beside a model's files
  (`kit.offerFiles`); `import/siteFiles.ts` decides what's kept, planned on the listing before any is asked for: by the
  kind table's `fromSite` (`fromCatalogue` for a catalogue site, one in `SITE_FILES_CATALOGUE`; a zip offered whole by
  the kind it `holds`), by the name and folder each will be kept under, and against one budget from
  `import_supporting_files`, at most `SITE_FILES_MAX_COUNT` files and `SITE_FILES_DOWNLOAD_FACTOR` times the limit
  downloaded. Each is fetched after the model's files as an optional download: a refusal, a block, a CAPTCHA or a
  timeout leaves it out and changes no state, never failing the import. A kept one is a `SUPPORTING` file, never a plate
  or the prepared print, and its `PrintFile.importedFrom` says where it was on the site; null means someone added it, as
  for every file from before the column. What's left out, and why, is in the import's answer (`skipped_files`) and, for
  an import in a job, in `ImportSkippedFile` rows only ever added, never by rewriting the job's payload. A site's zip
  (`kit.downloadSignedFile` with `others`, and MakerWorld's raw-files zip) offers what it holds beside the model's files
  the same way, read from the zip, which the import holds until it's done with it (`SiteFilesSession.dispose`); a zip
  with no mesh or laser file in it (a sliced 3MF isn't one) brings its CAD and sliced files and scripts as the model's
  own instead, never as optional ones. Pinned by `tests/siteFiles.test.ts`, `tests/siteZip.test.ts` (and "with sliced
  3MFs for its only plates"),
  `tests/providers/thingiverse.contract.test.ts` ("its other files"), `tests/providers/grabcad.contract.test.ts` ("its
  other files"), `tests/providers/threedexport.contract.test.ts` ("3DExport's other files"),
  `tests/importSkipped.test.ts` and `tests/storageCleanup.test.ts` ("counts every file from before it as added by
  someone").
- **A print profile brings its one plate; the rest is the site's other files.** A profile's file
  (`kit.downloadSignedFile` with `profile`) gives the profile the first mesh, laser or sliced file in it, a zip's first
  plate ahead of a G-code, a G-code alone or zipped included, and nothing else; one with none of those brings nothing,
  which NexPrint, Creality Cloud and Snapmaker turn down. Its zip is read for that plate alone, never for its CAD files.
  With `others`, everything else its zip holds, another model file, a CAD file or a script among them, is offered as the
  site's other files. A profile added to a model later keeps them too, a plate the model had untagged that is the
  profile's file byte for byte and is tagged with it included, within the limit less what the model keeps of its site's
  files (`SiteFilesSession`'s `keeping`), staged before its turn and read again in it, so files another import kept
  meanwhile count, and one from a place on the site the model keeps a file from already, renamed since or not, is left
  out. A site that lists a model's files apart from
  its profiles hands them to `kit.downloadListedFiles`: the design as the model's, a mesh judged over all of it (loose
  files before zips, a repair as an import), with no mesh what it stands on too, and the rest offered, a zip that gives
  the model nothing kept whole. A restore downloads the model again, then on a site whose profiles bring files
  (`SITE_FILES_FROM_PROFILES`) each of its other profiles until every place it asks for is offered at that very place;
  one that won't come ends the asking, what the site said stopping a run of many as a refusal of a file does, and one
  it no longer lists is passed over. Pinned by `tests/providers/contract.ts` ("each of a model's profiles", "a profile
  added to a model", "keeps none of them", "keeps none another import filled", "renamed since"),
  `tests/providers/crealitycloud.contract.test.ts` ("another model file and a script", "ahead of a G-code", "a G-code
  alone", "nothing to print", "untagged was its plate", "a later profile the site turns down"),
  `tests/makeronlineImport.test.ts` ("a G-code alone"), `tests/siteZip.test.ts` ("gives a repair its G-codes") and
  `tests/providers/voxelshare.contract.test.ts` ("lists beside its design", "a CAD file alone", "judges the mesh").
- **Each import keeps a site's other files, or none.** An import's "Include supporting files" switch
  (`include_supporting_files` on `POST /import`, `/import/links`, the list and profile routes and MCP `import_model`;
  a queued job stores it, and each model of a list or profiles job runs with it) set to false keeps none, each listed
  as `off`. Left out (an older Grab, a sync, a link with no dialog), the admin's limit decides, which caps them either
  way (`siteFilesLimitOf`). The design's own files, its scripts and a CAD file it stands on, come whatever it says. A
  MakerWorld print profile's 3MF carries none of the design's other files: its import asks for the design's raw-files
  zip, one of the account's daily downloads, only when it keeps site files and the design's file list names one
  (`makerworldSiteFileList`: not a script, a sliced file or a mesh), or the scripts' zip comes anyway, which is the
  same zip; a CAPTCHA on that ask starts no cooloff. The zip's meshes and sliced files are left out, the profile being
  the model's print, and a zip of documents alone is offered too. What the list names that the zip wasn't fetched for
  is listed as left out, and why. Through Grab it asks only when the request carries the switch. A Grab learns from
  `/api/health`'s `import_supporting_files` that the instance takes it: then its panels show the switch, it sends the
  last choice with every import (on until one is made), and a MakerWorld design goes with its whole file list,
  trimmed to names, types and folders, where that fits. An older instance gets neither. A profile added to a
  model asks for none, and a restore downloads the raw files, never a profile. Pinned by `tests/siteZip.test.ts` ("the
  import's switch off", "a MakerWorld print profile's import", "sliced files to the profile", "documents alone"), `tests/providers/cults3d.contract.test.ts` ("the import's switch off"), `tests/importQueueRoutes.test.ts`
  ("Include supporting files switch"), `tests/mcp.test.ts` ("Include supporting files switch") and
  `tests/makerworldParametricSource.test.ts` ("a Grab import's site files", "resolveMakerworldSiteFilesUrl", "without
  starting the cooloff", "a new Grab's list in its folders"), and in Grab by `background/importJobs.test.ts` ("the
  Include supporting files switch"), `content/panels/single.test.ts` ("the Include supporting files switch") and
  `providers/makerworld/pageData.test.ts` ("keeps a site's other files").
- **A site whose files only Grab gets keeps its extras through Grab, and never waits on them.** MakerOnline's import has
  the session an import keeps a site's other files with (`importCustom`). Its plan asks for the model's extras
  (`isMakeronlineExtra`: with print profiles every file but the script, without them what makes nothing on its own)
  only when the request carries the switch, on, while the admin's limit isn't Off, marked `extra`; for a model the
  library has, only those of its kept site files that are gone. Grab signs them after the model's own files, with no
  puzzle, within 15 s each and 60 s in all, up to the first it can't get, and an import never fails on one: what it
  didn't sign is listed as `fetch`, or `off` with the switch off. A model waiting for Grab keeps the switch it was
  queued with (`GrabImport.includeSupportingFiles`), which wins over Grab's own; MakerWorld's puzzle-waiting imports
  too. A restore of them (`SITE_FILES_RESTORE` "grab") parks the model for Grab under a print profile it has, marked
  `GrabImport.siteFilesOnly`, answering `waiting`: the visit adds no plate, even a profile its plan picked in place of
  one gone from the site, and a model deleted since isn't imported again (`restore_model_gone`, the entry dropped).
  Whatever Grab then brings of a model the library has, extras and files of its own on MakerOnline's hosts, fills
  those of its kept site files that are gone (`restoreOfferedSiteFiles`), after its plates, and counts as no import.
  A restore of the library's parks each such model, said once per site. An extra's link off MakerOnline's hosts is
  never fetched. Pinned by `tests/providers/makeronline.contract.test.ts` ("the model's
  extras (Q11)"), `tests/makeronlineApi.test.ts` ("asks a Grab that signs extras", "only for the extras named"),
  `tests/makeronlineImport.test.ts` ("MakerOnline's extras (Q11)"), `tests/makerworldGrabHandover.test.ts` ("by the
  Include supporting files switch of the import the CAPTCHA stopped"), and in Grab by
  `providers/makeronline/background.test.ts` and `providers/makeronline/signInPage.test.ts` ("within time limits").
- **A clean-up of supporting files deletes what its dry run showed.** Free up space's "Supporting files"
  (`services/supportingCleanup.ts`) deletes `SUPPORTING` files whose kind and format (`formatOfStored`) the admin both
  listed, and while "only kept from imports" is on only those with an `importedFrom`: never a plate, the prepared print
  or `LICENSE.txt`, and never the last script or CAD file of a model with no plates, which keeps the first
  `standAloneFiles` gives when the filter takes them all. The dry run (`POST /api/admin/storage/cleanup/supporting`)
  carries a fingerprint of the files it would take; the start plans again, is refused (409 `supporting_changed`) when
  that differs, and hands the plan it checked to the run, which reads each model again in a turn of its lane and
  deletes the planned files that still match in one journalled removal (`deleteSupportingFilesIn`, Journal 5), or none
  of them, counted as failed: so nothing the admin wasn't shown goes. It's for
  admins, runs only when asked (no kind is picked at first), tells each owner but the admin what went and logs the
  filter with what it planned. Pinned by `tests/supportingCleanup.test.ts`.
- **An admin acts on anyone's supporting file as its owner would.** The storage browser's delete, restore and remove
  entry (`services/storageFileActions.ts`) take a `SUPPORTING` file only, never a plate, the prepared print, the licence
  or a picture, and run the owner's own `deleteSupportingFile`, `restoreMissingSiteFiles` and
  `removeMissingSupportingFiles` for them: the same lane, journal and refusals (a plate-less model's last stand-alone
  file stays; an entry is removed only while its file is missing). Each is logged, and the owner, if it isn't the
  admin, is told of each one done. A search checks the disk only for the files it shows, or, asked for missing ones, for each
  model and supporting file it could match. Pinned by `tests/storageBrowser.test.ts`.
- **A missing supporting file is marked, and asked for again only by where it was.** A model's supporting file whose
  file is gone (missing by Fs 1, never one the disk can't answer for) is marked `missing` on the model's files
  (`services/siteFilesRestore.ts`, at `missing.look`). A restore fetches only missing entries whose `importedFrom` says
  where they were, from the site that gave them, each stored into its own entry (`refillFileRowIn`), which keeps its id,
  name and folder, at its place or, where a folder or a link that leads nowhere took that, beside it, which is left as
  it is: a site that lists its files is asked for those alone (`SourcedImport.listSiteFiles`), and a zip site's zip is
  downloaded again, the model files it brings let go (`SITE_FILES_RESTORE` says which), within the admin's limit less
  what the model keeps of its site's files. A file is matched to its entry by that place, or else by the only one on
  offer that differs from it by top folders alone, as a zip whose own files share more or fewer of them now loses
  another number (`placesAsked`), and that place near no other asked for; two entries at one place leave it missing. Of
  the files a site offers at one place, only the first is ever kept there, even when it's left out, so a restore asks
  for the one it was (`planSiteFiles`); the same goes for the files a model stands on that a provider downloads as they
  are (`firstAtEachPlace`). A zip's entry is at the place the zip gives it, where a provider keeps it under a name of
  its own (QIDI Maker's after the model, PIXUP's without upload numbers, `keptAs`). A model reset to its owner's own forgets its files' places, so no source linked
  later fills them. A CAD file a design with no mesh or laser file brought, from its zip or as its site lists it (K3),
  is the model's own while the model has no mesh or laser plate: it comes back whatever the limit and doesn't count
  against it, as at its import, however the site offers it now (`SiteFilesSession`'s `own`); beside a model's 3D files
  it counts against the limit like the rest, even when the zip brings it as a model file (`reserve`, which counts it
  among `SITE_FILES_MAX_COUNT` as well), whichever way its site offers it. One restore of a model runs at a time (a
  second answers 409), and nothing it took out of the zip is left behind. A removal drops only missing entries, stops
  before it drops any when the disk can't answer for one (Fs 1), and keeps what a model with no plates stands on when
  all of that is gone, which is the library repair's. The missing-files scan counts the missing supporting files of
  models that still stand, apart from the broken ones (`missingFilesService.ts`, `supporting`): those a listing site
  can give back, those a zip site gave (restored from their model's page, as that downloads the zip again) and those
  that can't come back, a site's file past the admin's limit among them, as a restore wouldn't ask for it
  (`siteFilesAskable`, which the restore and the model page's Restore offer read too: `supportingStateOf`); they never
  open the missing-files prompt. The library repair restores the first kind model by model (`restore`, from a listing
  site only), pausing between models as a reimport does and stopping on a rate limit, a download limit, a sign-in or a
  block, a file the site turns away for coming too often and a sign-in its link signer turns down included (`blocked`,
  `refused`), and removes the entries of the last (`remove`). A repair keeps the entry of a file a site gave whose
  file is gone, for a restore to fill, and drops the owner's own (`replaceModelPlates`); a model with no plates from a
  site that restores is repaired through the restore: a CAD file alone it stands on comes back by the restore, which
  fails the repair when it brings back none it stands on, with no download after it; with a script, the script comes
  by a download and the rest by the restore after it. What a repair's restore hears that would stop a run stops it,
  the model counted repaired. On a site whose files come only with Grab (MakerOnline), the CAD files a reimport brings
  go back into their entries (`refillCadEntries`), never as plates, and a gallery missing pictures comes back as a
  repair's does (`bringGalleryBack`). Whatever puts a model's files back forgets the library's last scan of its missing
  files (`forgetMissingFilesScan`), those back before a failure included. Pinned by
  `tests/siteFilesRestore.test.ts` ("a CAD file a listing site offered", "reset to the owner's own", "the admin's limit
  wouldn't let back"),
  `tests/siteZip.test.ts` ("gives a repair those plates", "gives back what it held", "the model's own CAD file", "charges a CAD file beside", "has a
  mesh in it now", "share fewer top folders now", "beside a folder that took its place", "two of the zip's entries",
  "leaves nothing", "one model at a time"), `tests/siteFiles.test.ts` ("the places a restore asks for", "counts a file
  kept some other way"), `tests/missingFiles.test.ts` ("supporting files gone from models that still stand"),
  `tests/repairKeeps.test.ts` ("for a restore to fill"), `tests/providers/makeronline.contract.test.ts` ("puts the CAD
  file"), `tests/providers/qidimaker.contract.test.ts` ("named after the model too"),
  `tests/providers/pixup3d.contract.test.ts` ("without the upload numbers"), `tests/providers/printables.contract.test.ts` ("the library's
  missing site files in one run", "only a CAD file", "coming too often", "turns the sign-in down",
  "turns its other files away"), `tests/providers/thingiverse.contract.test.ts` ("a script and a
  CAD file") and each zip or listing site's contract test (`expectSiteFilesRestored`).
- **Fs 1: only a missing file counts as missing.** Whether a plate's or a `PrintFile`'s file is there is asked through
  the file door (`modelFiles/storageFs.ts`): `fileState` answers file, missing or not-a-file, `openStored` opens one.
  Only ENOENT and ENOTDIR mean missing, and a folder isn't a file; nor, to a move, a rename or a role change, is a link, looked at
  without following it at each of its looks, so one in a model's folder is never moved away from where its target is
  found (its row stays, the file answered missing; `tests/modelFiles/journalMoves.test.ts`, `tests/modelFileEdits.test.ts`). A removal
  follows one, as removing a link takes away the link alone: a model's link goes with it while its target is still the
  file the removal journalled, and what it points at stays; a link whose target is gone by then is left
  (`tests/modelFiles/journalMoves.test.ts`). Any other error (EIO, EACCES, ELOOP) stops the
  operation before it removes or records anything, save in the repair's sweep, which runs once the plates are in: there
  the row whose look failed stays, and the rest go on. It holds for downloads and the zip, copies, Send to, MCP's
  `get_model_file`, partners' downloads, Migrate's export, publishing to a site, free paths, moves, a rename's look at the files it will move, the
  storage browser, the missing-files scan, removing missing entries and the repair. A plate with a `sourcePath` is read there only. It doesn't hold yet for pictures and the files made
  from a model's files, an upload's temporary files, the prune, a profile plate's size before it's matched and a new
  plate's recorded size: `tests/modelFiles/door.test.ts` lists every `existsSync` left with the step that removes it, and
  fails on a new one, and on a door call site no test fails. Pinned by `tests/modelFiles/door.*.test.ts`,
  `tests/publishFiles.test.ts`, `tests/repairKeeps.test.ts` and the rename cases in `tests/api.test.ts`.
- **Fs 2: a download serves the file it opened.** A model's file is opened first; its row is read again by id, and the
  open handle is served only while the row still names that path (`utils/sendStored.ts`), else the answer is 404. Not its
  size: a file may be edited in place, and its row keeps the size it was saved with. It covers plates, supporting files,
  the prepared print, the zip, Send to's link and upload, MCP's `get_model_file`, partners' downloads and the storage
  browser's (`GET /api/admin/storage/file`, by path: a plate's or file's row, else a picture in a pictures folder its
  model still keeps); copies still read by path. A system that can't reopen a handle by a path (no `/proc/self/fd` or `/dev/fd`: a backend run natively
  on Windows) reads the file by its path just after the row check instead. Pinned by `tests/modelFiles/serveByHandle.test.ts` and `tests/modelFiles/door.zip.test.ts`.
- **One delete.** Every way a model goes runs `removeModel` (`modelFiles/removeModel.ts`): the owner's delete, an
  admin's, the discard of a model that couldn't be made, and an account's tool models. It looks at the model's files
  first, and again under the model's row lock at any added since, so a disk error stops it with nothing removed; takes
  its rows down in one transaction under that lock, so a failure leaves the model whole; then removes every file and
  picture they named, in its folder and the old shared ones. A file it can't remove is logged and left; a picture is
  still removed quietly, as pictures aren't under these rules yet. Pinned by `tests/modelFiles/removeModel.test.ts`.
- **A model's files change by one request each.** `services/modelFileEdits.ts` is how the REST API
  (`POST /print/:id/files` and `PATCH /print/:id/files/:fileId`) and the MCP tools add files, rename them and change what
  they are to the model. Each file of an addition takes its own turn of the model's lane, so two additions to one model
  can interleave file by file (each name is still numbered apart from those saved before it). An added
  file goes by its kind unless the caller says what it is (`as`: a sliced or 3D file sent as `supporting` stays one,
  the slot empty or not); a sliced one takes the prepared slot only while it's empty, and only a role given (a copy's,
  or `setModelFileRole`) replaces the print, the one before kept as a supporting file (D4-J). An addition answers each
  file on its own, except when none of them is saved: the request then answers with one error, the first whose
  outcome is unknown, else the first refusal (REST and MCP alike); with an `op_id` each file has a key (a plate's upload ID, a file's operation key), so the request
  again answers with what the first one saved (its name and role as they were then) while that row stands, and with a
  409 once it was removed or moved between plate and file (a new row, `operation_result_gone` for a file), never saving
  it twice, for as long as its receipt is kept (a file's operation key 7 days after it settles, a plate's upload receipt
  with its model); a file it couldn't store is tried again, and other bytes under a key are refused (409), a try that failed once its
  writer recorded the key keeping what it was sent for that (one refused before, such as a document sent as a plate,
  records nothing, so a try again under that key is a new file). Two exceptions, both a .gltf scene's: one that
  couldn't be packed has no receipt, so a try again with other scene bytes is a new scene; and a saved scene is packed
  again before its receipt answers, so a try again that can't pack it answers with that error, never undoing what it
  saved, its files held with it as far as it can be read again to name them (one whose bytes can't be read names
  none, and they're saved as files of their own). A file a .gltf scene took
  has no receipt of its own: it answers with its scene's, so one two scenes share can answer with the other scene on a
  retry that saves the first; a file saved on its own keeps its own receipt. A key saved in one store (a plate's upload ID, a file's operation key) is refused by the other in the lane, so two overlapping requests never save it as both. A name is numbered apart from the model's plates and files in its folder (`availableFilename`) on an addition, a rename and a change between plate and file (one between supporting and prepared keeps its name and place, as it stays a file beside the plates), and a
  destination whose folder a file stands in the way of is refused at once (409), with no numbered name tried, even when a row also reserves the first name (`placeAt` in `freePrintFilePath`; a name a row reserves in a folder that isn't blocked is numbered, as any taken name is); and a `LICENSE.txt` of the model's own at its top level is
  kept as `LICENSE (original).txt`, numbered when that's taken (`keptFileName`, D4-O); one in a folder keeps its name. A supporting file's rename, and a change between plate and file,
  moves the file and switches its row in one journal operation; a plate's rename keeps its own order, the names
  committed first and the files moved after, which the same rename again finishes (`rename_unfinished`). The model's
  only plate, a tool's and a print profile's stay plates, and a rename with a role change the change would refuse
  renames nothing; a plate renamed as it leaves the plates goes to its new name in the role change's own operation. A
  supporting file's rename with a role change is two operations, the rename first: a role change that fails after it
  puts the old name back, and only a second failure doing so, or a stop between the two, leaves the new name, its row
  and file agreeing, for the same request again to finish.
  Pinned by
  `tests/modelFileEdits.test.ts`, `tests/mcp.test.ts` and `tests/apiToken.test.ts` (the `set_model_file_role` grant).
- **A model stands on its plates, or with none on a script or CAD file (D4-A).** Which of a model's files it stands on
  is `standAloneFiles` (`modelFiles/standAlone.ts`): its plates, else its supporting scripts, then its CAD files, by
  folder and name, the first being its `primary_file`. A new model is refused (400 `nothing_stands_alone`) only when none
  of its files would stand on its own, and a model with no plates keeps the last one (409 `last_stand_alone_file`)
  against a removal or a rename that makes it something else. The missing-files scan, Repair and an import's check of
  what's gone count only what it stands on. A repair of a model with no plates keeps the rows it stands on: a script the
  source gives back is stored into its row in one operation (`refillFileRowIn`), the rest of them go only once a file it
  stands on is there, and the repair fails (500 `script_not_kept`) while none is, so no failure, the database's
  included, leaves it standing on nothing, which the scan would pass over. A library copy and a partner's copy carry
  it, its files listed with what it stands on first. Pinned by `tests/standAlone.test.ts` and the intake cells for
  shape 6.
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
  to what its paths are built from (`relocatePrint`) is a turn too, for every trigger, and reads the model and all its
  plates in it, so the files follow the change saved last and a plate saved meanwhile moves too. Picture writers take short turns: one per picture added, per
  gallery transaction, per thumbnail. The one delete is a turn of its model; a merge is one turn holding every model it
  takes (`withModels`), its long transaction outside the claim; a copy sets the source's files aside in the source's
  turn and builds the copy from them outside it; a repair looks and swaps in one turn and fetches the pictures after;
  clean-up takes one model per turn; the file reuse backfill swaps each file in a short turn of its model and records
  it in another; Migrate's merge inserts models nothing knows yet in `bulkImport`. A card render is placed in a short
  turn too; 3D, slicer and build-plate previews, which have no rows, are placed in a short turn of their model
  (`withPlateModel`), which picks their folder, and renamed under the claim; one whose plate moved to another model on
  every look is given up for a later try, never put in the shared folder. Pinned by `tests/modelFiles/lane.test.ts`, `laneWriters.test.ts`, the plate cases in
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
- **Lane 7: lanes first, then the claim.** A lane call inside `claim` throws `LaneNestingError`; a turn may take the
  claim. Pinned by `lane.test.ts`.
- **Lane 9: a backup holds every model for a moment.** `pauseTurns` waits for the turns running or queued, keeps ones
  asked for meanwhile until it's released, and holds nothing when they don't end in time. Only a backup and a restore
  take it, a backup for the database's dump and the last changed files, so the two are of one moment; the copying
  before it holds nothing.
  Files that change without a model's turn (profile pictures) are copied both before the dump and after it, and one gone
  in between is kept, so whichever the dump names is in the backup.
  Pinned by "holding every model" and "holds a picture replaced while the database was dumped" in
  `tests/backups.test.ts`.
- **Backups are storage's own.** With no folder mounted for them they're in `.backups`, an internal folder like
  `.staging`: no model's path goes there, clean-up and the storage browser skip it, and a backup leaves out all of
  them, but for the `.migrate` folders of runs whose models couldn't be filed: rows still name the files there
  (`unfiledRuns`). A backup's files are named by their SHA-256 and shared between backups, so one is deleted only when every
  backup's manifest could be read and none names it. Pinned by `tests/backups.test.ts` and
  `tests/modelFiles/staging.test.ts`.
- **A restore is all or nothing.** Its files are copied to `.restore` and its database built in a schema of its own
  while people work. Then requests are refused (`backup/gate.ts`), every model is held, the plan of file moves is
  written down, and one transaction swaps the database in with the plan's marker. That row decides, as a journal's
  does: with it the moves go forward, at the next start if need be (`settleRestores`, before anything reads the
  library); without it `.restore` is dropped. Once swapped the process always ends, and no start serves the library
  while a file isn't in its place. A folder that can't be listed, or a file that can't be compared with the backup's,
  stops a restore before the swap (one of another size needs no reading: it's replaced), and a file the backup says it
  couldn't read is left as it is. No SQL from a backup is run, only its rows are read. Pinned by
  `tests/backupRestore.test.ts`.
- **A copy of a backup holds nothing up, and is whole or not listed.** Backups are copied to places away from the server
  (`backup/copies.ts`, an S3 bucket in `s3.ts` or a Google Drive in `drive.ts`) after they're made, beside everything: copying takes neither the place a
  backup runs in nor a turn, and only reads the backup folder, holding the backup it's at (`holdBackup`). Its failure is
  the place's, never the backup's. A set's `info.json` goes last and is deleted first, each file is checked against its
  SHA-256 as it's sent, and what a cut-off copy sent is found and used by the next. Small files go in packs, deleted only
  when no backup there names anything in them, and, as in the folder, nothing is deleted while a manifest there can't be
  read or a listing is incomplete. Automatic ones past the number kept go only while automatic backups are on. One instance copies to a place at a time (`owner.json`), checked before a backup is listed and before anything
  unnamed is deleted. A restore stops the copying, and keeps the places connected now (`swapDatabase`). Pinned by
  `tests/backupPlaces.test.ts` and `tests/backupDrive.test.ts`.
- **A backup that isn't kept here is a backup once a place has all of it.** With `keepHere` off (`backup/away.ts`) the files
  a place lacks are sent straight from storage, each checked against its SHA-256, before the backup is made; it then
  copies only what changed since, and its set is sent before anything here is dropped. It takes the place a backup runs
  in and holds the copying off, which would clear files no backup names yet; what a failed one sent stays for the next
  (`seeding`). A backup here is deleted only when every place that's on has all of it, asked right before. Pinned by "backups not kept on the
  server" in `tests/backupDrive.test.ts`.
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
  keep is queued while the model is busy. A profile match's hashes are recorded the same way. A sliced file's facts,
  read before a role change, are kept while the file is still the one read (inode, size and modified time), through a
  move by what `move` answers it moved, and never for one written to as it moved; a file made the print without them
  gets none of what its row held, and one written over since they were read loses its hash too (its size stays). A
  model's print facts, read of its first plate when it has no prepared print, go when a move finds that plate written
  to. A move across
  disks refuses (409 `file_changed`) a copy whose original changed while it was copied, so no row keeps a size, hash or
  facts of other bytes. Pinned by `lanePictures.test.ts`, the profile cases in
  `tests/imports.test.ts` and `tests/modelFileEdits.test.ts`.
- **An edit that saved answers success.** The files' move after an edit is logged when it fails; saving the edit again
  moves them. Pinned by `lanePictures.test.ts`.
- **A database switch waits for no turn.** `testAndSwitchDatabase` is refused while a turn is open. Pinned by
  `tests/importGuards.test.ts`.
- **An older answer never undoes a newer change.** `Print.revision` rises in every commit of a turn (`lane.tx` and the
  journal's `commit`), in raw SQL so `updatedAt`, which partners read as "updated", stays; every other update of the
  model's row through the client raises it too (`modelFiles/revision.ts`, a Prisma middleware on every client), as do
  a merge's commit, a repair's sweep of missing files and a site link added or removed. `GET /print/:id` reads the model in one REPEATABLE READ snapshot
  (`loadFullPrint`), so its revision says what was read with it. The model page (`modelSnapshot`) shows an answer only
  when its revision isn't lower than the one shown, and drops a load at an equal revision when an answer landed while
  it was out. A field read on its own, as the licence (`GET /print/:id/license`, with its row's revision), stays as shown
  in an answer below that revision. Pinned by `tests/modelFiles/printRevision.test.ts`, `tests/licenses.test.ts`,
  `tests/siteLinks.test.ts` and the web app's `modelSnapshot.test.ts`.
- **Journal 1: files first, rows last.** A model's files are in place before the one transaction that writes their
  rows (`modelFiles/journal.ts`): a plate added to a model, a supporting file, prepared print, script or `LICENSE.txt`.
  No row is ever at the `"pending"` placeholder, and none is written for a file that isn't in place (one removed
  outside Thingport later keeps its row, see the moves below). A new model is one operation (`createPrint`): its
  files are placed by `placeAll`, which journals every placement in one write before the first rename, and its row,
  plates and files are written in the commit, so no model is listed before its files are in. A copy, a partner's copy and Migrate's library importer save their supporting files and prepared print in that
  create too. A plate's first generated thumbnail is placed through the journal and committed with its
  `thumbGenerated` flag (`saveGeneratedPlateThumbnail`), so a save that fails or is cut off takes it back instead of
  leaving a file later renders would take for the owner's; a redraw of our own render is written over it in place.
- **Journal 2 and 3: written before, decided by one row.** Each operation (an addition, a move of the model's files, a
  removal) has one `ModelOperation` row. Each entry is written before the storage change it describes: a placement's
  candidates, each move as it's planned (before its rename, after the moves planned before it), every removal. The
  commit flips the row from RUNNING to COMMITTED in the transaction that writes the rows, or rolls back.
- **Journal 4: a lost answer is settled, never guessed.** A commit whose answer went unread flips the row to ABORTED
  under a 5 s lock timeout: one row changed, what it placed is taken back and what it moved put back; none, the status
  says what to finish; a timeout is unknown, answered 503. An unknown outcome, or an undo that failed, is settled at the
  start of the model's next turn, before its writer reads a row (Lane 8; a settlement that can't finish answers 503).
  An operation that stops on a failure before its commit ends with `throw await abandon(op, err)`: its own error once
  what it placed or moved is taken back, else 503 `still_settling`, never the error over a file still in place.
  Pinned by "an operation abandoned after a failure" in `tests/modelFiles/journal.test.ts`, which also refuses an
  `abort` followed by a `throw` anywhere in `src`.
- **Journal 5 and 8: removals after the commit, by identity.** What an operation removes (a removed plate, supporting
  file, prepared print or licence file, a deleted model's files, a replaced prepared print, the original of a move
  across disks) goes after the commit, only while it's still the file journalled (size, nanosecond mtime and inode; one
  journalled before inodes were recorded, by the first two), and a move's original only while its copy is still as it
  landed at its new place (inode, size and modified time), looked at first so the original's look is the last before
  it goes (a copy that can't be looked at leaves the original for the next try, unless the original is gone already,
  which ends that removal); one that isn't is left, logged and counted in System health (`mismatched_files`,
  `tests/modelFiles/journal.test.ts`); one where nothing was when it was journalled
  (a repair's missing plates, whose places the new ones take) removes nothing and counts nothing. A placement taken back removes only its own
  file: at the place its "placed" entry records (by its inode too, a copy across disks' included), or, where a crash left none, at a candidate holding the file staged
  with its inode (one journalled before inodes were recorded leaves such a file, and counts it). A move is put back only while the file is the one moved (by its inode too) and its old place is free, the same way; a move looks at its file again right before the rename, after the look at its new place, and refuses (409 `file_changed`) one that changed or was replaced (`tests/modelFileEdits.test.ts`, "moves nothing when another file took the original's place while its new place was looked at"), and after it refuses a new place with no file or another inode; one written to in between keeps its inode and is journalled as it is, so its undo puts it back, or is put back at once when that, or the look at its new place, fails (a case-only move back to its old spelling). Its undo takes a file at the old place by its inode alone, written to since, only on the move's word that it put that file back (kept in memory, as the journal couldn't be written); after a restart, or with no such word, the file is left and counted (`tests/modelFileEdits.test.ts`, "counts a file at a move's old place"); its row takes the size it landed with and drops its hash and what was read of it for the backfill (`bytesAfter`, `tests/modelFileEdits.test.ts`). A move refused before it renamed anything, or one across disks, is journalled as having stayed, so its undo counts no file it couldn't put back. Left open: no look and removal is one step, so a copy another program removes between its look and its original's removal leaves the row at a missing file, as any file removed behind Thingport's back does. And a rename can't be made conditional on the file it takes, so another program that replaces a file between that last look and the rename has its file moved, the move refused, and the file left at the new place while the row keeps the old one; Repair finds that model. A copy across disks is told by its size and stamp, not byte for byte, and its journalled name is the operation's own: another program that writes into it between the copy's last write and the look at it, or puts a file at it before a crash lets its stamp be recorded, has that file taken for the copy.
- **Moves through the journal.** A move of a model's files after a change (`relocatePrint`), each pass of a plate
  rename and the licence file's return to its name are one operation each: every file is renamed under the claim as
  it's planned, so the next plan finds its place taken, every row's new place is written in the commit, and a failure
  puts every file back. A file that isn't there keeps its row and is logged, never recorded somewhere it didn't go. A
  plate whose place another file of the same move was leaving goes to the fallback beside it, and a second operation,
  after the commit, takes it there. A case-only rename in a folder that folds case goes through a journalled name (a
  second hard link at the new spelling, on a disk that tells case apart, is a file of its own, so the place is taken);
  across disks (EXDEV) the file is copied beside its place and the original removed after the commit, refused (409
  `file_changed`) when the original's change time moved as it was read, as a writer that puts its bytes and modified
  time back still moves it (`tests/modelFiles/journalMoves.test.ts`).
- **Journal 6: a repeated key replays.** An operation's `clientKey` answers a repeat with what the first did once it
  committed, 409 while it's still under way here, and runs again after an abort. What a keyed create of one's own files
  adds after it (`createUploadedModel`'s photos, in the gallery or kept as files) goes under keys of its own, so a
  repeat adds what the first didn't, and nothing twice: a photo the first kept as a file stays one. A keyed create whose
  model was deleted since makes it again, and what went in under those keys was the old one's: the new one gets it all
  (`tests/modelFiles/journalCreate.test.ts`).
- **Journal 7 and 9.** The staged file, the destination folder and a move's source folder are synced before the commit; a settled operation
  without a key is deleted once it's finished, a keyed one after 7 days.
- **Settled at start-up.** Before the server listens, `reconcileAtBoot` settles other boots' RUNNING operations (what
  they placed taken back, what they moved put back), finishes committed ones' removals, deletes develop's leftover `"pending"` rows, and clears other boots' staging; what
  it can't settle shows in System health (`unsettled_operations`).
- **Staging 1, 2 and 4.** Uploads, imports, zip entries, consume, copies, partners' copies, MCP, OwlCAD and Studio
  stage their files on the storage disk (`modelFiles/staging.ts`, `STORAGE/.staging/<boot>/`), so placing one is a
  rename: across disks (EXDEV) it's copied to a journalled name beside its place, synced, then renamed. A boot's
  folder goes at the next start. Nothing that lists models' files looks inside `.staging` or `.migrate`, and only
  files not bound for storage use the system's temp folder.
- **Staging 3: the claim is a leaf.** `claim` (`modelFiles/claim.ts`) holds file calls only: a database query inside
  it throws under tests and is logged elsewhere (the write guard); a claim or a lane taken inside it always throws.
  Placements, moves and moves back take it; nothing copies under it. `utils/storageLock.ts` is gone.
- **Staging 5 and 6.** A placement or move whose folder a prune removed makes it again, up to three times, and folders
  are pruned by `rmdir` only. Sharing a stored copy (Identical files set to share) clones it into staging, for plates
  and supporting files, so placing is the rename.

Journal 1 to 9 and Staging 1 to 6 are pinned by `tests/modelFiles/journal.test.ts`, `journalMoves.test.ts` (moves,
removals, plates), `journalMutation.test.ts` (the identity check taken out), `staging.test.ts`, `removeModel.test.ts`,
the door's move cases, the sharing cases in `tests/fileReuseKinds.test.ts` and the first-thumbnail cases in
`tests/previewImageThumb.test.ts`; the claim by `lane.test.ts`.

Lane 4 (no network and no long file work in a turn) holds for pictures: they're decoded and encoded before their turn,
which only writes, renames and records. The one exception is cover recovery (`resumeCoverWork`), which encodes the
picture it picks inside its turn. It holds for plates and supporting files added on their own: `addPlatesToPrint` and
`saveFileFromTemp` stage before the turn (an upload ID's file hashed there too), and a plate's thumbnail, format and
check of a shared copy are made after it. A role change reads a sliced file's facts before its turn and makes a new
plate's thumbnail after it; the model's print facts, read from its first plate when that changes, are read in it, as a
plate's removal reads them. Those added inside
another writer's turn (an upload into a model, an import's profile plates, a repair) are staged in it; a supporting
file's check of a shared copy is made once that turn has ended (`lane.afterCommit`), and a sliced plate's picture is
read then too, as `assertNoLane` in `extractSlicerThumbnail` makes sure (pinned in
`tests/files/slicerPicture.test.ts`). A new model's
files are staged, shared and read before its turn too. Known exceptions elsewhere: a copy's source turn sets its files
aside by clone, or by copy where the disk can't clone; a repair's turn places the downloaded files. `assertNoLane` already stops downloads (`import/download.ts`),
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
- **The claim.** `modelFiles/claim.ts` is one process-wide promise chain for checks followed by renames: a placement's
  look and rename, a move's and a move back's, a 3D, slicer or build-plate preview's rename, and a packed preview's swap. It holds
  file calls only (Staging 3). A caller queuing for it reaches the checkpoint `lock:claim`, with the key it gives (an
  operation's model).
  - Besides the model's lane, the one per-model lock is `perModel` (one copy per user and original,
    `modelCopyService.ts`). A rename holds its model's turn from its name commit through its file moves, and a plate's
    removal, a reorder and an upload's older-server lookup each take a turn, so none of them reads or moves a file
    while a rename moves it. A caller queuing for a turn reaches the checkpoint `lock:lane`, with the model's id.
  - Two Postgres advisory locks last only to their transaction's commit: `lockPlateList` (`printCreation.ts`), taken
    by a plate's append, removal and reorder and by a rename's name commit, and `lockPreviewGallery`
    (`previewImageService.ts`) for the gallery's positions, cover recovery and the thumbnails written in a
    transaction. Every writer of those rows is in a turn, so they're never contended; they stay as a second line.
    Repair's swap (`replaceModelPlates`, `modelFilesReplace.ts`) replaces a model's plates in the repair's turn, so no
    append or reorder runs between its steps.
- **Pictures and the claim.** Thumbnails, gallery photos and description images are written in turns of their model's
  lane, as a folder move is, so neither runs during the other; so is a card render's placement. 3D, slicer and
  build-plate previews are placed in a short turn of their model and renamed under the claim.
- **Claim order.**
  - A plate's or a `PrintFile`'s file is placed first, through the journal, and its row is written after (Journal 1).
  - A removed row's file goes after the row's removal commits (Journal 5).
- **Temporary files** bound for storage are staged on its disk (Staging 1); download zips for a browser and files
  published out to a site use the system's temp folder.
- **Repair** (`modelFilesReplace.ts`) replaces the model's plates. It looks at every file of the model first, in one
  turn, so a disk error stops it with nothing removed. After the swap it drops only the rows whose files
  are gone, save a supporting file a site gave, kept for a restore to fill, in a second turn where a row whose look
  fails stays and is logged. The prepared print stays when its file is
  there, and `LICENSE.txt` is written again.
- **Prepared print.** A sliced file saved without a role takes the model's prepared slot only while it's empty, so of
  several the first is the print and the rest supporting files. One saved with the `PREPARED` role given (a copy of a
  print) takes the slot, and the print before it stays as a supporting file: nothing is deleted either way. In a
  model's create, the first file given the role takes the slot over a sliced file without one before it.
- **A tool's plates.** A plate with a `sourcePath` reads a tool's file, under `storage/tools/<tool>/<version>/`
  (`toolsService.ts`): one file for every user's copy of the tool's model.
- **Stops and crashes.** A stop lets turns under way finish within `SHUTDOWN_GRACE_MS` (`lifecycle.ts`). What a crash,
  or a turn the grace cut, left of an addition, a move or a removal is settled at the next start (`reconcileAtBoot`): a
  move that didn't commit is put back, one that did keeps its files, and a new model cut off before its commit leaves
  nothing. A create with a key (an import job's link `item:<id>`, a zip job's `job:<id>:<n>`, a consumed model's
  sources) answers a repeat with the model the first made, so a run cut off after the commit doesn't save it twice;
  a link cut off after its model was saved is marked done at the next start. The start tries the settling pass up to
  five times, only when it fails with an error, before it serves; an operation it can't settle stays unknown, settled at
  the start of the model's next turn or at the next start.
- **The consume folder** removes a file it imported, a zip among them, only while it's still the one it read (path,
  size and mtime), so one written over it meanwhile stays for the next run. The file is taken aside by a rename into
  the folder's hidden `.thingport-removing` and looked at there, so what's looked at is what goes; one that changed is
  put back, never over a newer file, and what a stop leaves aside is put back at the next start. A create that answers with an error is
  looked up by its key: saved, its files go as if it had answered; not settled yet, they stay for the next run, with
  the zip or the packed scene's files they came from (even ones a scene that went in shares), and the run's own staged
  copies of them go at its end; only one never saved sets them aside in Not imported. A scene set aside goes with its
  files, hard-linked where the disk allows (so a write to an original before it goes is kept) and copied where it
  doesn't, never over a file; a zip's scenes go together or not at all, so the next run sets each aside once. The
  watcher looks at files a run kept again after a minute, twice as long each time they're still kept, up to 15 minutes.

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
6. Don't park inside the claim and then wait on anything that takes it: every placement, move and move back does.
7. Rows written by hand aren't for the invariants.

The same invariants check a whole library with `npm run storage:check` (`backend/scripts/storageCheck.ts`). It's
read-only and exits 1 on a violation. Run it from `backend/` with `DATABASE_URL` and `FILE_STORAGE` pointing at a
scratch copy of a real library (`pg_dump` into a new database migrated to develop, and a copy of its storage folder),
never at a live instance's. It's run at each phase end of a storage change.

## The cases table

`backend/tests/intake/cases.ts` holds what every way in makes of the same files today: uploads, MCP, the consume
folder, files added to a model, a site's page, links, zip links, repairs and copies, each fed the same shapes of files
(model files, documents, a script, CAD sources, sliced files, pictures, zips, a glTF scene, a licence, system files).
`cases.test.ts` runs each cell through its real way in and checks all of what it made: every model, each file's role
and folder, the photos, and what was refused or left out. The web app's ways (`web-folders`, `web-files`,
`upload-zip`) send what `useUploadImport` sends: the server's plan, then its requests.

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
   through them.
3. Post one pull-request comment answering the findings that are only in the review's body.
4. CodeRabbit reviews the push on its own. The retry bot asks again for one its rate limit refused (2 reviews an hour),
   and for a `full review` when a review had nothing to say.

The review checks each fix in the new diff, so a case a fix missed comes back as an ordinary finding of that round.
Mention `@coderabbitai` only to ask it something.

- **Nitpicks only** means the latest review raises no comment labelled Critical, Major or Minor. Trivial and nitpick
  items never block: fix them if it's cheap, otherwise answer them.
- **Merging:**
  - Once an incremental review is nitpicks only, ask for `@coderabbitai full review`. Fix its findings in incremental
    rounds, and when those are nitpicks only, ask for another full review.
  - A pull request always finishes with a full review: merge only when the latest review is a full review of the head,
    it's nitpicks only, and every check is green.
  - Before merging, list every thread. Answer each one whose last comment is CodeRabbit's and newer than ours.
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
