import type { Print } from "../../api/prints";
import type { SupportingItem } from "./SupportingFilesList";

/** The files a model keeps beside its plates, as its lists show them: its prepared print first, when that's a file of
 *  its own, then its supporting files. */
export function supportingItems(print: Pick<Print, "id" | "supporting_files" | "prepared_print">): SupportingItem[] {
  const prepared = print.prepared_print;
  const own: SupportingItem[] =
    prepared?.id && prepared.filename
      ? [
          {
            key: prepared.id,
            name: prepared.filename,
            folder: prepared.folder ?? null,
            size: prepared.size ?? null,
            // Its own file, so a download is the file shown, whatever takes the slot meanwhile.
            url: `/print/${print.id}/files/${prepared.id}`,
            kind: prepared.content_kind ?? undefined,
            caps: prepared.caps ?? undefined,
            print: true,
          },
        ]
      : [];
  return [
    ...own,
    ...(print.supporting_files ?? []).map((file) => ({
      key: file.id,
      name: file.filename,
      folder: file.folder ?? null,
      size: file.size,
      url: file.url,
      kind: file.content_kind,
      caps: file.caps,
      missing: file.missing,
      restore: file.restore,
    })),
  ];
}
