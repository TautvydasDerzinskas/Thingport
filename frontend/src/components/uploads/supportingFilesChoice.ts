// The import dialog's "Include supporting files" switch (Q11). It starts from the admin's limit on a site's other files
// and remembers the last choice made in this browser; with the limit Off it's off, and can't be turned on.

import React from "react";
import { importsApi } from "../../api/imports";
import type { SiteFilesLimit } from "../../api/admin";

const KEY = "thingport_import_supporting_files";

export type SupportingFilesChoice = {
  /** What the import is sent. */
  on: boolean;
  /** The admin's limit is Off: nothing would be kept either way. */
  locked: boolean;
};

/** The switch as it starts: off and locked with the limit Off; otherwise the last choice made here, or on. `limit` is
 *  null until it's known, or when it couldn't be read, which leaves the choice to the server's cap. */
export function startingChoice(limit: SiteFilesLimit | null, remembered: boolean | null): SupportingFilesChoice {
  if (limit === "off") return { on: false, locked: true };
  return { on: remembered ?? true, locked: false };
}

/** The last choice made in this browser, or null for none, or storage that can't be read. */
export function readRememberedChoice(storage?: Pick<Storage, "getItem">): boolean | null {
  try {
    // Inside the try: a browser that denies storage throws on reaching it.
    const value = (storage ?? window.localStorage).getItem(KEY);
    return value === "1" ? true : value === "0" ? false : null;
  } catch {
    return null;
  }
}

export function rememberChoice(on: boolean, storage?: Pick<Storage, "setItem">): void {
  try {
    (storage ?? window.localStorage).setItem(KEY, on ? "1" : "0");
  } catch {
    // A browser that keeps nothing starts from the admin's limit each time.
  }
}

/** The switch for a dialog: the admin's limit is read each time it opens (`open`), as an admin may change it. */
export function useSupportingFilesChoice(open: boolean) {
  const [limit, setLimit] = React.useState<SiteFilesLimit | null>(null);
  const [remembered, setRemembered] = React.useState<boolean | null>(() => readRememberedChoice());
  React.useEffect(() => {
    if (!open) return;
    let live = true;
    importsApi
      .getSupportingFilesLimit()
      .then((next) => live && setLimit(next))
      // Unknown, the switch stays as it was left: the server caps what's kept either way.
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [open]);
  const choice = startingChoice(limit, remembered);
  const setOn = React.useCallback((on: boolean) => {
    rememberChoice(on);
    setRemembered(on);
  }, []);
  return { ...choice, setOn };
}
