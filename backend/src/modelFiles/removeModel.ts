import type { Plate, PrintFile } from "@prisma/client";
import { prisma } from "../db";
import { createLogger } from "../logger";
import { deleteAdapted3mfs } from "../services/adapted3mfCache";
import { descriptionImageFile, removeAsset } from "../services/modelAssets";
import { removeGalleryFiles } from "../services/previewImageService";
import { printFilePathOrNull } from "../services/printFileService";
import { PENDING_STORAGE_PATH } from "./pending";
import { managedPlatePath, removeAssetHome, removePlatePictures } from "../services/printService";
import { abort, beginOp, commit, intend, removalOf } from "./journal";
import { withModel, type Lane } from "./lane";

// One way a model goes, for the owner's delete, an admin's, the discard of a model that couldn't be made, and an
// account's: its files journalled as removals, its rows in one commit, then each file while it's still the one
// journalled (Journal 5), and every picture the rows named. A tool's plate reads the tool's file, which stays.

const log = createLogger("model-files");

/** What a removed model was, for what its caller does after: an author or tag only it had, the activity entry. */
export type RemovedModel = { userId: string; name: string; authorId: string | null; tags: string[] };

/** Where the files its rows name are. A tool's plate names the tool's file, which isn't the model's, and a file not
 *  yet in its place names none. */
function filesOf(rows: { plates: Plate[]; files: PrintFile[] }): string[] {
  const plates = rows.plates.filter((plate) => !plate.sourcePath).map((plate) => managedPlatePath(plate));
  const files = rows.files
    .map((file) => (file.storagePath === PENDING_STORAGE_PATH ? null : printFilePathOrNull(file)))
    .filter((where): where is string => where !== null);
  return [...plates, ...files];
}

/** Removes the model and everything of it, or nothing when a look at one of its files fails first, in a turn of its
 *  lane: nothing adds to the model while it goes. Null when it was gone already. A file that isn't the one journalled
 *  once the rows are gone is left and counted, and one that can't be removed waits for the next start. */
export function removeModel(printId: string): Promise<RemovedModel | null> {
  return withModel(printId, "delete", (lane) => removeNow(lane, printId));
}

async function removeNow(lane: Lane, printId: string): Promise<RemovedModel | null> {
  const gone = await prisma.print.findUnique({
    where: { id: printId },
    include: {
      plates: true,
      files: true,
      previewImages: { select: { id: true } },
      descriptionImages: { select: { id: true, mime: true } },
    },
  });
  if (!gone) return null;
  const begun = await beginOp(lane, "delete", { printId, userId: gone.userId });
  if ("replay" in begun) throw new Error("A delete has no key to replay");
  const { op } = begun;
  try {
    // Looked at first: a disk that can't answer stops the delete before anything goes.
    const removals = [];
    for (const abs of filesOf(gone)) removals.push(await removalOf(abs));
    await intend(op, removals);
  } catch (err) {
    await abort(op);
    throw err;
  }
  await commit(
    op,
    async (tx) => {
      await tx.printFile.deleteMany({ where: { printId } });
      await tx.previewImage.deleteMany({ where: { printId } });
      await tx.descriptionImage.deleteMany({ where: { printId } });
      await tx.print.delete({ where: { id: printId } });
    },
    { reread: async () => undefined },
  );

  const attempt = async (what: string, step: () => Promise<unknown>) => {
    try {
      await step();
    } catch (error) {
      log.warn(`couldn't remove ${what} of a deleted model`, { print: printId, error });
    }
  };
  const home = gone.assetsPath;
  const owners = [...gone.plates, ...gone.previewImages, ...gone.descriptionImages].map((row) => row.id);
  for (const plate of gone.plates) {
    await attempt("a plate's adapted copies", () => deleteAdapted3mfs(plate.id));
    await attempt("a plate's pictures", () => removePlatePictures(plate.id, home));
  }
  for (const image of gone.previewImages) await attempt("a photo", () => removeGalleryFiles(home, image.id));
  for (const image of gone.descriptionImages) {
    await attempt("a description image", () => removeAsset(home, descriptionImageFile(image)));
  }
  await attempt("the pictures folder", () => removeAssetHome(home, owners));
  return { userId: gone.userId, name: gone.name, authorId: gone.authorId, tags: gone.tags };
}
