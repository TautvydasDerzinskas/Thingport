// The import's "Include supporting files" switch (Q11), as the web app's import dialog has it, for an instance whose
// health check says it takes one. It starts from the admin's limit, off and locked when that keeps none, and otherwise
// from the last choice made in Grab, or on. A change is kept at once, and the background sends the kept choice with
// every import (background/api.ts supportingFilesField), panels without the switch included.

import { STORAGE_KEYS } from "../../shared/storage";
import { MANIFESTS } from "../../providers/index.generated";
import { t } from "../../shared/i18n";
import { ctx } from "../context";
import { api, escapeHtml } from "../runtime";
import { panelQuery } from "../shell";

export type SupportingFilesState = { on: boolean; locked: boolean };

/** Null where the instance takes no switch: an older one, whose limit decides as it always has. */
export async function loadSupportingFiles(): Promise<SupportingFilesState | null> {
  if (!ctx().supportingFiles) return null;
  const [limit, stored] = await Promise.all([
    // Unknown, it starts from the last choice: the instance caps what's kept either way.
    api<{ limit: unknown }>("GET", "/import/supporting-files").then(
      (answer) => answer.limit,
      () => null,
    ),
    chrome.storage.local.get(STORAGE_KEYS.includeSupportingFiles).catch(() => ({})),
  ]);
  if (limit === "off") return { on: false, locked: true };
  const remembered = (stored as { includeSupportingFiles?: unknown }).includeSupportingFiles;
  return { on: typeof remembered === "boolean" ? remembered : true, locked: false };
}

function hint({ on, locked }: SupportingFilesState): string {
  if (locked) return t("supportingFilesOff");
  // A profile's 3MF brings none of the design's other files: their zip is one of the account's daily downloads.
  if (on && ctx().classification.provider === MANIFESTS.makerworld.id) return t("supportingFilesMakerworldCost");
  return t("supportingFilesHint");
}

export function supportingFilesHtml(state: SupportingFilesState | null): string {
  if (!state) return "";
  return `
    <label class="tg-toggle${state.locked ? " tg-toggle--locked" : ""}">
      <input id="tg-supporting-files" type="checkbox" ${state.on ? "checked" : ""} ${state.locked ? "disabled" : ""} />
      <span>
        <span class="tg-toggle__label">${escapeHtml(t("supportingFiles"))}</span>
        <span class="tg-toggle__hint" id="tg-supporting-files-hint">${escapeHtml(hint(state))}</span>
      </span>
    </label>
  `;
}

let keeping: Promise<unknown> = Promise.resolve();
// The switch the panel shows now, if any.
let shown: SupportingFilesState | null = null;

function show(state: SupportingFilesState, on: boolean): void {
  state.on = on;
  const input = panelQuery<HTMLInputElement>("#tg-supporting-files");
  if (input) input.checked = on;
  const line = panelQuery("#tg-supporting-files-hint");
  if (line) line.textContent = hint(state);
}

/** Keeps each change as the last choice, and says what it costs as it changes. */
export function wireSupportingFiles(state: SupportingFilesState | null): void {
  shown = state;
  const input = panelQuery<HTMLInputElement>("#tg-supporting-files");
  if (!state || !input || state.locked) return;
  input.addEventListener("change", () => {
    show(state, input.checked);
    keep(input.checked);
  });
}

function keep(on: boolean): void {
  keeping = chrome.storage.local.set({ [STORAGE_KEYS.includeSupportingFiles]: on });
  // Answered by the import that waits on it; nothing to say before one does.
  keeping.catch(() => undefined);
}

/** A choice kept from another tab, shown by the switch this page shows, which a single import sends. */
export function showKeptSupportingFiles(on: unknown): void {
  if (!shown || shown.locked || typeof on !== "boolean" || !panelQuery("#tg-supporting-files")) return;
  show(shown, on);
}

/** Before an import starts: the choice just made is the one the background sends. One that couldn't be kept is tried
 *  once more, and throws if it still can't, so the import doesn't go with the choice before it. */
export async function supportingFilesKept(): Promise<void> {
  try {
    await keeping;
  } catch {
    if (!shown || shown.locked) return;
    keep(shown.on);
    await keeping;
  }
}

/** The switch as a list's import sends it from this page; nothing without one. */
export function supportingFilesBody(state: SupportingFilesState | null): { include_supporting_files?: boolean } {
  return state ? { include_supporting_files: state.on } : {};
}
