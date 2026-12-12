import { useEffect, useMemo, useState } from "react";
import { adminApi, type SupportingFilter, type SupportingOverview } from "../../api/admin";
import { UnauthorizedError } from "../../api/client";
import { latestRequests } from "../../utils/latestRequests";

// Waits for a run of clicks on the chips to end before asking for the dry run.
const ASK_AFTER_MS = 200;

const keyOf = (filter: SupportingFilter) => JSON.stringify(filter);

type Kinds = SupportingOverview["kinds"];

/** What to ask about: the picked kinds still there, and their formats but those spared. */
export function supportingFilter(
  there: Kinds,
  kinds: readonly string[],
  spared: readonly string[],
  importedOnly: boolean,
): SupportingFilter {
  const picked = there.filter((each) => kinds.includes(each.kind));
  const formats = [...new Set(picked.flatMap((each) => each.formats.map(({ format }) => format)))];
  return {
    kinds: picked.map((each) => each.kind),
    formats: formats.filter((format) => !spared.includes(format)),
    imported_only: importedOnly,
  };
}

/** The formats of the picked kinds, each with what it holds over all of them, most first; `on` unless spared. */
export function pickedFormats(there: Kinds, kinds: readonly string[], spared: readonly string[]) {
  const totals = new Map<string, { files: number; bytes: number }>();
  for (const each of there) {
    if (!kinds.includes(each.kind)) continue;
    for (const { format, files, bytes } of each.formats) {
      const sum = totals.get(format) ?? { files: 0, bytes: 0 };
      totals.set(format, { files: sum.files + files, bytes: sum.bytes + bytes });
    }
  }
  return [...totals.entries()]
    .map(([format, sum]) => ({ format, ...sum, on: !spared.includes(format) }))
    .toSorted((a, b) => b.bytes - a.bytes || a.format.localeCompare(b.format));
}

/** Free up space's supporting files: the kinds and formats picked, "only kept from imports", and the server's dry run
 *  of them. No kind is picked at first; a picked kind's formats are all on until one is spared. */
export function useSupportingCleanup(onUnauthorized?: () => void) {
  const [kinds, setKinds] = useState<string[]>([]);
  const [spared, setSpared] = useState<string[]>([]);
  const [importedOnly, setImportedOnly] = useState(true);
  const [answer, setAnswer] = useState<{ key: string; overview: SupportingOverview } | null>(null);
  const [failed, setFailed] = useState(false);
  const [requests] = useState(latestRequests);

  const there = answer?.overview.kinds;
  const filter = useMemo(
    () => supportingFilter(there ?? [], kinds, spared, importedOnly),
    [there, kinds, spared, importedOnly],
  );
  const key = keyOf(filter);
  // The dry run shown is of what's picked now, not of a pick still being asked about.
  const current = answer !== null && answer.key === key;
  // What to ask about: the picks, while the dry run shown isn't of them. A failed ask isn't repeated until they change.
  const wanted = current ? null : key;

  useEffect(() => {
    if (wanted === null) return;
    const requested = JSON.parse(wanted) as SupportingFilter;
    const timer = window.setTimeout(() => {
      const isLatest = requests.next();
      adminApi.previewSupportingCleanup(requested).then(
        (overview) => {
          if (!isLatest()) return;
          setFailed(false);
          setAnswer({ key: keyOf(requested), overview });
        },
        (err: unknown) => {
          if (!isLatest()) return;
          if (err instanceof UnauthorizedError) onUnauthorized?.();
          else setFailed(true);
        },
      );
    }, ASK_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [wanted, requests, onUnauthorized]);

  useEffect(() => () => requests.cancel(), [requests]);

  const formats = useMemo(() => pickedFormats(there ?? [], kinds, spared), [there, kinds, spared]);

  const toggle = (list: string[], item: string) =>
    list.includes(item) ? list.filter((each) => each !== item) : [...list, item];
  const ready = filter.kinds.length > 0 && filter.formats.length > 0;

  return {
    /** null until the first answer. */
    overview: answer?.overview ?? null,
    /** The last ask failed, and the dry run shown isn't of the picks: a pick back to one it is of shows it again. */
    failed: failed && !current,
    kinds,
    formats,
    importedOnly,
    /** The filter to start with; null while nothing is picked, or the dry run shown isn't of it yet. */
    filter: ready && current ? filter : null,
    /** Whether the dry run shown is of the picks as they are. */
    current,
    /** Everything there is to pick from, as `importedOnly` allows. */
    total: (there ?? []).reduce((sum, each) => sum + each.bytes, 0),
    /** Reads the dry run again; the one shown counts as out of date until it's in. */
    refresh: () => setAnswer((previous) => previous && { ...previous, key: "" }),
    toggleKind: (kind: string) => setKinds((previous) => toggle(previous, kind)),
    toggleFormat: (format: string) => setSpared((previous) => toggle(previous, format)),
    setImportedOnly,
  };
}

export type SupportingCleanupState = ReturnType<typeof useSupportingCleanup>;
