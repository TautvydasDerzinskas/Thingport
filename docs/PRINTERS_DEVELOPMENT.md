# The printer catalogue

"Open adapted" makes a 3MF's copy for the slicer it's opened in, and for the printer it's printed on: Thingport needs
to know the printers the slicers know. The catalogue is every printer the slicers Thingport opens files in ship a
profile for (about a thousand): its bed, height and nozzles, its picture, and each slicer's own names for it and for
the process and filament presets it uses. It's built from those slicers' profiles and committed, so the server reads
it offline.

## How it fits together

```
scripts/printers/sources.json   the slicers, each pinned to a release
  └─ npm run printers:update ──▶ backend/assets/printers/   (committed; never edited by hand)
                                  ├─ index.json          every printer's summary: brand, model, bed, height, nozzles
                                  ├─ brands/<brand>.json a brand's printers in full, each slicer's preset names
                                  ├─ filaments/<slicer>.json  the filaments a slicer has for every printer
                                  ├─ names.json          every preset, model and definition name, as its printer
                                  ├─ covers/<id>.webp    pictures, 256 px at most
                                  └─ SOURCES.md          each source's release, commit and licence
backend/src/printers/catalogue.ts   reads it as asked for: the index once, a brand when one of its printers is wanted
  └─ npm run printers:sync ──▶ extension/public/printers/   Grab's copy (committed; never edited by hand)
```

The generator (`scripts/printers/`) fetches each source's profile folders at its release, as a shallow sparse checkout
in a cache outside the repo (`PRINTER_SOURCES`, the OS temp folder by default), and reads them:

- **`lib/orca.mjs`**: OrcaSlicer's format, which Bambu Studio and the slicers built on them use too. A vendor's
  `<Vendor>.json` lists its printer models; `machine/`, `process/` and `filament/` hold the presets, each
  `inherits`-ing a parent. Each printer preset gets the filaments made for it: the one to name for each filament type
  (a generic where there is one) and for each product, a preset's name without the printer it's tuned for ("Bambu PLA
  Basic"). Products go by name because the slicers give one product different ids. Filaments that go with every
  printer, as OrcaSlicer's filament library does, are written once per slicer, in `filaments/`.
- **`lib/prusa.mjs`**: PrusaSlicer's vendor bundles (`<Vendor>.ini`), whose presets may inherit several parents.
- **`lib/cura.mjs`**: Cura's machine definitions, which inherit down to `fdmprinter`.
- **`lib/condition.mjs`**: the `compatible_printers_condition` language presets use to say which printers they fit,
  parsed and evaluated without `eval`, by the grammar and value types of the slicers' placeholder parser (what it can't read,
  its functions among them, makes a condition unreadable), and by each slicer's own parser where they differ: Bambu
  Studio's, which Creality Print and QIDI Studio have, refuses an index on a single value, works out both choices
  of a ternary (so one it can't work out is refused even where it isn't taken) and keeps a text in quotes as written,
  where OrcaSlicer's, the other forks', reads past such an index, skips the choice not taken and unescapes a text it
  reads. A condition is read as text with its escapes first, as the
  slicers read the setting, then parsed. A printer's settings reach a condition as the slicer gives
  them: each read as that slicer's own option type (each Orca fork's, which differ, and a key it doesn't declare passed
  over, as it passes one over), each option a printer preset holds and it doesn't set at that slicer's own default
  (Bambu Studio's and QIDI Studio's single-extruder multi-material is off, the other Orca forks' on) and no other
  setting (each slicer removes any other from a printer preset, a process's layer height say),
  per-extruder lists sized as the slicer sizes them when it loads the preset (PrusaSlicer's one item per nozzle;
  OrcaSlicer's padded to one per extruder variant, and without single-extruder multi-material its variants rebuilt one
  list per nozzle and each of its extruder options sized per nozzle or variant; Elegoo Slicer and Orca-Flashforge as
  OrcaSlicer, each by its own extruder and variant options, and padding each base preset before another inherits it
  too; Snapmaker Orca and Anycubic Slicer Next padding none and rebuilding no variants, sizing their own extruder options
  per nozzle; Creality Print as they do but with single-extruder multi-material on too, its variant options per extruder
  variant (one where there are none) and its layer height limits one per extruder variant where a printer gives as many
  nozzle variants; Bambu Studio and QIDI Studio doing none of it, keeping a printer's lists as written), and an item
  of an Orca-format slicer's lists of enums as the number its own name stands for. A JSON setting that isn't text or a
  list (null, a number, true), or a list of mixed items, is passed over, as the Orca forks pass it
  over, leaving the inherited one; a JSON list is read from the text the slicers make of it, a list within it set apart
  by `#`. A preset is listed unless its `instantiation` is `false` exactly, as the slicers compare it, or, stating none,
  its name says G-code (`Acme One gcode`, a template only there to be included). OrcaSlicer's
  `includes` (presets layered over a preset's parent) isn't applied: a preset with it is reported as a problem, so a
  release that starts using one shows in the update's report. A list the slicer refuses stops it reading the rest of
  the file, in its keys' sorted order, and the reader stops there too, applying none of the settings after it, and
  reports it: its `inherits`, `instantiation` and `name` too, so a preset stopped before `inherits` has no parent, one
  stopped before `instantiation` and `name` is a base listed nowhere, and one stopped between them (which the slicer
  would list nameless) isn't listed either. A key the slicer doesn't declare, or declares and drops (`handle_legacy`'s
  ignore list), it passes over before reading its value: not applied, and not where it stops. A filament inheriting
  its printers in a list the slicer refuses (a preset giving its own is such a base) is left out with a problem rather
  than read as fitting every printer; a condition whose text is
  empty (an empty JSON list's) restricts nothing, as one not given doesn't: a filament naming no printers then fits
  every one, and an Orca-format process, listed only for the printers it names or, where it names none, its condition
  fits, is listed for none (a PrusaSlicer print naming neither fits every printer). A preset that names its printers
  goes with those alone, its condition unread, as in the slicers. A `nil` in a list of an option the slicer
  doesn't let be nil fails the file (PrusaSlicer's bundle) when the slicer loads it: the reader passes that setting
  over, leaving the inherited one, and reports it. `lib/optionTypes.mjs`
  holds those types, defaults, numbers, the options that may be nil, those dropped and the options sized to a printer's
  nozzles for PrusaSlicer and each Orca-format source, and the options each Orca-format source sizes to its extruder
  variants, where it has them;
  `scripts/printers/option-types.mjs` generates it from their `PrintConfig.cpp`, `Preset.cpp` and `PrintConfig.hpp`.

A copy for a printer (`backend/src/adapter/printer.ts`) names these presets. What it needs for one printer in one slicer
is its recipe, which `backend/src/adapter/recipe.ts` makes of a catalogue printer: `backend/src/printers/targets.ts`
for the server, and Thingport Grab from its own copy.

## Grab's copy

Thingport Grab makes copies for a printer in the browser, without an instance, so it carries the catalogue too:
`extension/public/printers/`, written by `npm run printers:sync` from `backend/assets/printers/`. It holds only what
Grab uses:

- `index.json`: every brand and printer, with the bed's shape and size, height, nozzles, extruders, and which of the
  slicers below have a preset for it. Enough to list and draw them. There are no pictures; Grab draws its own.
- `brands/<id>.json`: each slicer's presets for the brand's printers, only for the slicers that load a printer's
  presets by name (`targetsPrinter` in `backend/src/adapter/slicers/`). The process lists and filament maps its presets
  share are written once and named by index.
- `filaments/<slicer>.json`: those slicers' filaments for every printer.

Grab's popup lists printers from the index; a brand's file is read only when a copy for one of its printers is made
(`extension/src/printers/catalogue.ts`). Its test makes every printer's recipe from both copies and expects the same
one. The commit hook runs the sync when the catalogue or the slicer profiles change, `printers:update` runs it too, and
CI fails when the copy is out of date (`npm run printers:check`).

`lib/merge.mjs` makes one entry of each printer's records (`lib/identity.mjs` says which records are the same printer:
the brand from a table of spellings, the model name without the brand and without setups like "Combo" or "MMU3").
Its facts come from the best source for it: the maker's own slicer, then OrcaSlicer, the other makers' slicers, Bambu
Studio's copies of other brands' printers, PrusaSlicer, Cura. Every slicer's own preset names are kept, so a copy can
name the preset the user's slicer has for their printer.

## Updating it

1. Bump a source's `ref` in `scripts/printers/sources.json` to its new release. For PrusaSlicer or an Orca-format
   source, run `node scripts/printers/option-types.mjs` too, for their options' types, defaults and enum numbers.
2. Run `npm run printers:update`. It prints what it read, then a line with the printer count, pictures and how many
   beds and heights the sources disagree on; the report, with each source's problems, is in the cache folder.
3. Run the backend's `tests/printerCatalogue.test.ts` and Grab's `src/printers/catalogue.test.ts`, then commit
   `backend/assets/printers/` and `extension/public/printers/` with the source change, and
   `scripts/printers/lib/optionTypes.mjs` too after a PrusaSlicer or Orca-format bump.

A printer whose id changes (a renamed model) is a new printer to anything that stored the old id, so look at ids
that disappear before committing.

## Adding a slicer

Add it to `sources.json`: `format` is `orca`, `prusa` or `cura`, `paths` the folders the profiles are in, `id`
Thingport's slicer id when Thingport opens files in it, and `brand` when it's that maker's own slicer, whose data for
their printers comes first. Use a release of the slicer's own repository, and check its licence: profiles are taken
from the slicers' AGPL and LGPL releases, never from a settings repository without a licence. For an `orca` source, run
`node scripts/printers/option-types.mjs` for its option types, enum numbers, printer defaults and options that may be
nil too; `tests/printerCatalogue.test.ts` checks each has them: option types and printer defaults not empty, and the
numbers of each list of enums it declares.

Those tables say how the slicer reads a value, not how it loads its presets, which forks change. Read the pinned
release's placeholder parser, `ConfigOptionFloats::deserialize`, `Preset::normalize` and its vendor loader
(`load_vendor_configs_from_json`), then add the source's id to each set in `lib/orca.mjs` whose rule it shares with
the slicer the set names: `BAMBU_PARSER`, `KEEPS_LISTS`, `EMPTY_IS_ZERO`, `EXTENDS_VARIANTS`, `NOZZLE_ROWS`,
`PADS_EACH_PRESET` and `READS_INCLUDES`. Each set's comment says what to look for. Add a profile fixture to the
catalogue test for each rule it differs from OrcaSlicer in: the tests pass whichever sets a new id is in.

When records of one printer don't come together, prefer a rule in `lib/identity.mjs` that explains the difference;
`ALIAS_OVERLAY` is for renames no rule can infer, and should stay short.
