# Print queue

A print queue the household shares. Add a model from its page, see who has what waiting or printing, drag each print
to **Printing**, **Printed** or **Failed**, and keep the history, so nobody prints the same thing twice by accident.

- **Add to print queue**, under Tools in the menu beside a model's Open button, asks for an optional note for whoever
  prints it (colour, size, filament, how many: a click on one starts it), then adds it without opening anything. When
  someone already has the model waiting or printing, it asks first: printing it twice is fine, by accident isn't. One
  queued while you write the note is asked about before it's added, your note kept.
- On the board, **Add model** at the end of **Queued** opens the model picker: pick one or several and they go to the
  bottom of your queue. One already waiting or printing asks first, as above; with several, those are skipped.
- In a model grid, turn on edit mode, select one or more models and open the **Print queue** menu in the toolbar. **Add to print queue**
  adds them in grid order and skips models already waiting or printing. **Remove from print queue** removes your
  waiting jobs for those models and their copies after one confirmation. The result toast can open the board.
- The model's page shows a **Print queue** chip for each person: who has it queued, is printing it, or printed it and
  when. It shows on everyone's copy of the model, whether they copied it from one another or imported it from the same
  page. Clicking a chip opens the board with that model's prints outlined, and **+ Queue** beside them adds it.
- The board has a column per status. Each print is its own, so the same model can be queued and printed any number of
  times, by anyone. New jobs go to the bottom of **Queued**, with the oldest at the top. Drag your own queued cards
  into the order you want, or use **Move up** and **Move down** in a card's menu. You can also drag your cards between
  columns. The menu holds status actions, a note (settings, filament, how it went), and Remove. Filter the board by person.
- **Shared with everyone** is whom your prints reach: everyone who can use tools, or only the people you pick. You
  always see everyone's who shares with you.
- **Let someone else print your requests**: in the same dialog, pick **See and print them**. Those people then get
  **Print it** on your waiting cards, and can drag your prints between columns and reorder your queue, as you can;
  removing a print stays yours, as Thingport makes sure, and a print they start while you're asked to remove it stays.
  They can read your notes, but the board doesn't let them change them (Thingport lets people you allow change what you
  share, so that part is the board's). A band on the card, and its menu, say who's
  printing it or printed it, and so does your chip on the model's page. When they mark it **Printed** or **Failed**, you get a notification that opens the board.
- **Your models open to them while they wait or print**, so whoever prints them can view, download and slice them,
  without you sharing them in a collection first. Only with **See and print them** picked, only your own models, and
  only while the instance's social features are on. A model closes once none of your prints of it is waiting or
  printing: with two of it queued, finishing one leaves it open for the other. **See my prints** closes them at once, as
  Thingport stops lending them the moment you choose it; your board also saves your prints to match the choice, and checks again as it reads them, so a choice made on another
  device is followed once your board is open. A choice you make finishes even if you close the board straight after;
  when it can't read your prints as you choose, it says so, and the ones it missed follow at the board's next read.
  When a save the board makes as it reads fails, it keeps reading but waits two minutes before saving again; when it
  can't read your choice, it changes nothing.

It keeps everything in Thingport, through `thingport.shared`: no outside service, nothing about the model's files.
Thumbnails are read as whoever looks at the board, so a model they can't open shows its initial instead.

## For tool authors

The tool is small on purpose, to show `commands`, a part of the model page (`modelPage.info`) and `thingport.shared`
working together, with the metadata's `"shared": { "helpers": true, "lendModels": true }`:

- `source/queue.js`: the jobs, their statuses, the board's columns and what a model's page shows (tested in
  `source/test_queue.mjs`).
- `source/ui.js`: the board, `run()` for adding or removing jobs, and `modelInfo()`, which draws the chips into the info box.

Each job is a shared entry `job:<id>`, saved with the model it's about, so `shared.list({ model })` finds it from that
model and every copy of it. It lends that model (`lend`) while it waits or prints, once the user lets people print
theirs (the audience's `helpers`) and the audience's `lendsModels` says models can open (social features on;
`thingport.social()` where an older Thingport instance doesn't say); the model stays open while any
of the user's jobs lends it, and Thingport shuts them all the moment the user takes back **See and print them**, whatever
the entries still say. Someone else's job the reader may print comes back `editable`, and is changed with
`shared.replace(previous, next, { owner, notify })`, with the value and `lend` it was read with as `previous`. It keeps
their model lent while the job waits or prints, and lends it again when the job goes back there, since letting the
reader print theirs (`editable`) is their choice to lend, while social features are on as the reader's board last read
them: turned on since, the model opens at the writer's next board read. The user's own changes go the same way, over the job as
the board read it, so a change of the person printing it meanwhile isn't overwritten, and each asks the user's choice
again as it saves. Choosing in the share dialog (all the user's jobs as stored then, read once more when that fails, then the board's with
a warning and a read after; it finishes once the board is closed too) and every read of the board save the user's jobs
again where their lending doesn't match the choice. After one a read started fails, reads go on but save nothing for
two minutes; one from the share dialog sets no wait. Something under a job's key that isn't a job lends nothing, so
one still lent is shut. An entry without `lend`, from an older Thingport instance, isn't matched. When the choice can't
be read (`lendingOn` gives null), a save keeps the lending of a waiting or printing job, a new job is saved unlent,
and a job moved to Printed or Failed stops lending, as always; reads match nothing. The user's saves give the model
the job is stored with (the entry's `modelId`), never the one its value names: Thingport keeps that link whatever a
helper writes in the value, so a helper can't point a job at another of the user's models to have it lent. Only an
entry from an older Thingport instance, which gives no `modelId`, is saved with the value's model. The job keeps who moved it on as `printer`, of which the board shows only the id and name, never a picture link written
into the value. Remove deletes a job only as the user saw it (`replace(previous, null)`), as removing a selection does. The chips are worked out from those as the page shows them: for each person, a printing
job first, then a waiting one, then the latest finished. They're drawn again when a job changes on the page.

Build after changing `source/`: `node source/build.mjs`, then `node source/test_queue.mjs`.
