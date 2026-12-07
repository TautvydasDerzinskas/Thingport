import { kindOfStored, type Kind } from "../files/kinds";

// Which of a model's files stand on their own (D4-A, K3): its plates; with none, its scripts, then its CAD sources.
// A model keeps one, or is a model of its owner's pictures alone.

type PlateRow = { id: string; filename: string; position: number };
type FileRow = { id: string; filename: string; role: string; folder?: string | null };

/** A model's rows, as much of them as the rule reads. */
export type ModelRows = { plates: readonly PlateRow[]; files: readonly FileRow[] };

/** A file that stands on its own: a plate, or a supporting script or CAD source of a model with no plates. */
export type StandAloneFile = { id: string; filename: string; role: "plate" | "supporting"; kind: Kind };

// A model with no plates leads with what it's generated from, then what it's drawn in.
const P0_ORDER: readonly Kind[] = ["script", "cad"];

/** By folder, then name, then id: a folder's own files before those of a folder inside it. */
export const byFolderAndName = (
  a: Pick<FileRow, "id" | "filename" | "folder">,
  b: Pick<FileRow, "id" | "filename" | "folder">,
) => (a.folder ?? "").localeCompare(b.folder ?? "") || a.filename.localeCompare(b.filename) || a.id.localeCompare(b.id);

/** The model's files that stand on their own: its plates in order; with none, its scripts, then its CAD sources, each
 *  by folder and name. */
export function standAloneFiles(rows: ModelRows): StandAloneFile[] {
  if (rows.plates.length) {
    return rows.plates
      .toSorted((a, b) => a.position - b.position)
      .map((plate) => ({ id: plate.id, filename: plate.filename, role: "plate", kind: kindOfStored(plate.filename) }));
  }
  const supporting = rows.files
    .filter((file) => file.role === "SUPPORTING")
    .map((file) => ({ file, kind: kindOfStored(file.filename) }));
  return P0_ORDER.flatMap((kind) =>
    supporting
      .filter((each) => each.kind === kind)
      .map((each) => each.file)
      .toSorted(byFolderAndName)
      .map((file) => ({ id: file.id, filename: file.filename, role: "supporting" as const, kind })),
  );
}

/** The file the model's main action is about: its first plate, else its first script, else its first CAD source. */
export function primaryFile(rows: ModelRows): StandAloneFile | null {
  return standAloneFiles(rows)[0] ?? null;
}

/** Whether a file can go without leaving the model with nothing that stands on its own: a plate never when it's the
 *  last, and a script or CAD source of a model with no plates not when it's the last of those. */
export function canRemove(
  rows: ModelRows,
  ref: { id: string; role: "plate" | "file" },
): true | "last-plate" | "last-stand-alone-file" {
  if (ref.role === "plate") return rows.plates.length === 1 && rows.plates[0].id === ref.id ? "last-plate" : true;
  const standing = standAloneFiles(rows);
  if (rows.plates.length || standing.length !== 1) return true;
  return standing[0].id === ref.id ? "last-stand-alone-file" : true;
}
