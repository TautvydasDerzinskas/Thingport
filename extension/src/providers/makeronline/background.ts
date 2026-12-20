// MakerOnline: the user's sign-in, and its files. Its download call wants a Risk-Token that only MakerOnline's own
// anti-bot script makes, in a real makeronline.com page, so Grab asks the instance which files a model needs, has the
// page sign each one, the same way its own Download button does, and hands the signed links to the instance. Imports
// started anywhere else wait on the instance until Grab sees a makeronline.com page (runWaitingImports).

import { CREDENTIAL_HOSTS } from "../_lib/credentialHosts.generated";
import type { Print } from "../../shared/api";
import type { MakeronlineSignedFile } from "../../shared/messages";
import { apiCall, supportingFilesField } from "../../background/api";
import { importSingle } from "../../background/importJobs";
import { recordRecentImport } from "../../background/recentImports";
import type { SessionSource } from "../../background/sessionSync";
import { MANIFESTS } from "../index.generated";
import { type BackgroundMessages, type Handlers, senderTabId } from "../../shared/messages";
import { MAKERONLINE_PICK } from "./pick";
import { type DownloadRequest, type SignAnswer, signInPage } from "./signInPage";
import { backgroundText } from "../../background/localize";

const SITE = MANIFESTS.makeronline.site;
const ACCESS_COOKIE = MANIFESTS.makeronline.sessionCookies.token;
const TASK_POLL_INTERVAL_MS = 1000;
// A burst of downloads looks automated to MakerOnline too.
const SIGN_GAP_MS = 1500;
// How long the user has to solve the puzzle MakerOnline shows before it hands over a file.
const PUZZLE_MS = 3 * 60_000;
// The model's extras are signed within these, one file and all of them: an import never waits long for what it can do
// without.
const EXTRA_ASK_MS = 15_000;
const EXTRAS_MS = 60_000;

function tokenUserId(token: string): string | null {
  try {
    const part = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const payload = JSON.parse(atob(part)) as { sub?: unknown; id?: unknown };
    return typeof payload.sub === "string" ? payload.sub : typeof payload.id === "string" ? payload.id : null;
  } catch {
    return null;
  }
}

export const makeronlineSession: SessionSource = {
  async read() {
    const cookie = await chrome.cookies.get({ url: SITE, name: ACCESS_COOKIE });
    const token = cookie?.value ? decodeURIComponent(cookie.value) : null;
    return token ? { value: token, body: { token }, userId: tokenUserId(token) } : undefined;
  },
};

// MakerOnline's own answer codes for the download call.
const CODE_OK = 0;
const CODE_SIGNED_OUT = -1;
const CODE_CAPTCHA = 1003;

/** The signed link in a download answer: the page treats `data` as the link itself; an object is read leniently. */
function signedUrl(data: unknown): string | null {
  if (typeof data === "string" && /^https:\/\//i.test(data)) return data;
  if (data && typeof data === "object") {
    const record = data as Record<string, unknown>;
    for (const key of ["url", "download_url", "downloadUrl", "file_url"]) {
      const value = record[key];
      if (typeof value === "string" && /^https:\/\//i.test(value)) return value;
    }
  }
  return null;
}

/** The tab or the instance failed, not the model: every later one would fail the same way, through no fault of its
 *  own. */
class RunStoppedError extends Error {}

/** Signing cannot succeed for this or any later waiting item until the page state changes. */
class SigningBlockedError extends Error {}

/** The files a link needs, signed in `tabId`, a makeronline.com tab. Throws with a reason the user can act on.
 *  `puzzles` where the user just asked for them on that page: then a puzzle MakerOnline wants solved first is shown
 *  there, as its own Download shows it, rather than turning the import down. `include`, the import's "Include
 *  supporting files" switch, for an instance that takes it: on, the plan may ask for the model's extras too, which are
 *  signed after the rest within EXTRA_ASK_MS each and EXTRAS_MS in all, and left out where they aren't. */
export async function resolveMakeronlineFiles(
  tabId: number,
  url: string,
  scope: "url" | "designer" | "all",
  { puzzles = false, include }: { puzzles?: boolean; include?: boolean } = {},
): Promise<MakeronlineSignedFile[]> {
  let plan: { requests: DownloadRequest[] };
  try {
    plan = await apiCall<{ requests: DownloadRequest[] }>("POST", `/import/${MANIFESTS.makeronline.id}/plan`, {
      url,
      scope,
      ...(include === undefined ? {} : { include_supporting_files: include }),
    });
  } catch (err) {
    // fetch rejects with a TypeError when the instance can't be reached; an answer it gave is about the model.
    if (err instanceof TypeError)
      throw new RunStoppedError(await backgroundText("makeronlineCouldNotReachThingport", { detail: err.message }), {
        cause: err,
      });
    throw err;
  }
  const files = await signRequests(
    tabId,
    plan.requests.filter((request) => !request.extra),
    puzzles,
  );
  return [
    ...files,
    ...(await signExtras(
      tabId,
      plan.requests.filter((request) => request.extra),
    )),
  ];
}

/** The model's extras, signed in the page within the time limits, with no puzzle shown: those it hands over before the
 *  first it doesn't, or the time runs out. Never throws: the import goes on without the rest, which the instance lists
 *  as not come. */
async function signExtras(tabId: number, requests: DownloadRequest[]): Promise<MakeronlineSignedFile[]> {
  if (!requests.length) return [];
  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: signInPage,
      args: [
        requests,
        SIGN_GAP_MS,
        ACCESS_COOKIE,
        CREDENTIAL_HOSTS["makeronline-site"].exact,
        0,
        { notOnSite: "", requestFailed: "" },
        { askMs: EXTRA_ASK_MS, untilMs: Date.now() + EXTRAS_MS },
      ],
    });
    const answers = (result?.result as SignAnswer[] | undefined) ?? [];
    const files: MakeronlineSignedFile[] = [];
    for (const [index, answer] of answers.entries()) {
      const link = answer.code === CODE_OK ? signedUrl(answer.data) : null;
      if (!link) break;
      files.push({ url: link, name: requests[index].name, profile_id: null, extra: true });
    }
    return files;
  } catch {
    return [];
  }
}

async function signRequests(
  tabId: number,
  requests: DownloadRequest[],
  puzzles: boolean,
): Promise<MakeronlineSignedFile[]> {
  let answers: SignAnswer[];
  const messages = {
    notOnSite: await backgroundText("makeronlineNotOnSite"),
    requestFailed: await backgroundText("requestFailedGeneric"),
  };
  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: signInPage,
      args: [
        requests,
        SIGN_GAP_MS,
        ACCESS_COOKIE,
        CREDENTIAL_HOSTS["makeronline-site"].exact,
        puzzles ? PUZZLE_MS : 0,
        messages,
      ],
    });
    answers = (result?.result as SignAnswer[] | undefined) ?? [];
  } catch (err) {
    throw new RunStoppedError(
      await backgroundText("makeronlineCouldNotAskFiles", {
        detail: err instanceof Error ? err.message : String(err),
      }),
      { cause: err },
    );
  }
  const files: MakeronlineSignedFile[] = [];
  for (const [index, answer] of answers.entries()) {
    const request = requests[index];
    if (answer.code === CODE_CAPTCHA && answer.unsolved) {
      throw new SigningBlockedError(await backgroundText("makeronlinePuzzleUnsolved"));
    }
    if (answer.code === CODE_CAPTCHA) {
      throw new SigningBlockedError(await backgroundText("makeronlineCaptcha"));
    }
    if (answer.code === CODE_SIGNED_OUT) throw new SigningBlockedError(await backgroundText("makeronlineSignIn"));
    const link = answer.code === CODE_OK ? signedUrl(answer.data) : null;
    if (!link)
      throw new Error(
        await backgroundText("makeronlineNoFile", {
          name: request.name,
          detail: answer.message ? `: ${answer.message}` : "",
        }),
      );
    files.push({ url: link, name: request.name, profile_id: request.profile_id });
  }
  return files;
}

/** For Download adapted: one 3MF's link, signed in the page as its own Download does, its puzzle shown there too, as
 *  the user just clicked on that page. */
export async function signMakeronlineFile(
  tabId: number,
  { key, fileType, id, name }: BackgroundMessages["SIGN_MAKERONLINE_FILE"]["payload"],
): Promise<string> {
  if (typeof key !== "string" || !key || (fileType !== 1 && fileType !== 2) || !Number.isSafeInteger(id)) {
    throw new Error(await backgroundText("grabBackground.notModelFileOnSite", { site: "MakerOnline" }));
  }
  const payload = {
    key,
    file_type: fileType,
    is_batch_down: 0,
    ...(fileType === 2 ? { print_profile_id: id } : { mold_id: id }),
  };
  const [file] = await signRequests(
    tabId,
    [{ payload, name: String(name), profile_id: fileType === 2 ? String(id) : null }],
    true,
  );
  return file.url;
}

/** Runs in the page itself (world: "MAIN"), so it must stand on its own. Keeps the print profile and model file the
 *  page has picked on <html>, from its store, as they change: once per page, however often it's asked. False while
 *  the store isn't there yet. */
function watchPickInPage(attribute: string): boolean {
  type Store = {
    watch: (read: (state: unknown) => unknown, then: (value: unknown) => void, options: { immediate: boolean }) => void;
  };
  const page = window as unknown as { $nuxt?: { $store?: Store }; thingportPickWatched?: boolean };
  const store = page.$nuxt?.$store;
  if (typeof store?.watch !== "function") return false;
  if (page.thingportPickWatched) return true;
  page.thingportPickWatched = true;
  store.watch(
    (state) => {
      const model = (state as { model?: { print_profile_id?: unknown; model_profile_id?: unknown } } | null)?.model;
      return `${String(model?.print_profile_id ?? "")}|${String(model?.model_profile_id ?? "")}`;
    },
    (value) => document.documentElement.setAttribute(attribute, String(value)),
    { immediate: true },
  );
  return true;
}

export async function watchMakeronlinePick(tabId: number): Promise<boolean> {
  const [result] = await chrome.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    func: watchPickInPage,
    args: [MAKERONLINE_PICK],
  });
  return result?.result === true;
}

/** `include_supporting_files`: the switch the import was queued with, null where it was left to Grab; absent from an
 *  older instance. */
type WaitingImport = {
  id: string;
  url: string;
  scope: string;
  collection_id: string | null;
  include_supporting_files?: boolean | null;
};
type TaskState = { status: "running" } | { status: "done"; result: Print } | { status: "error"; detail: string };

async function pollTask(taskId: string): Promise<Print> {
  for (;;) {
    const task = await apiCall<TaskState>("GET", `/import/tasks/${taskId}`);
    if (task.status === "done") return task.result;
    if (task.status === "error") throw new Error(task.detail);
    await new Promise((resolve) => setTimeout(resolve, TASK_POLL_INTERVAL_MS));
  }
}

let waitingRun: Promise<number> | null = null;
// A tab that asked while a run was going: what it queued may have come after that run read the list.
let rerunTabId: number | null = null;

/** Imports what waits on the instance for Grab, using `tabId`'s makeronline.com page to sign the files. One run at a
 *  time, whichever tab asks, and one more after it for anyone who asked meanwhile; resolves to how many came in
 *  altogether. Never throws: what fails is recorded on the instance. */
export function runWaitingImports(tabId: number): Promise<number> {
  if (waitingRun) {
    rerunTabId = tabId;
    return waitingRun;
  }
  waitingRun = (async () => {
    let total = 0;
    for (let next: number | null = tabId; next !== null;) {
      rerunTabId = null;
      total += await runWaiting(next);
      next = rerunTabId;
    }
    return total;
  })().finally(() => {
    waitingRun = null;
    rerunTabId = null;
  });
  return waitingRun;
}

async function runWaiting(tabId: number): Promise<number> {
  const waiting = await apiCall<WaitingImport[]>("GET", `/import/${MANIFESTS.makeronline.id}/waiting`).catch(() => []);
  if (!waiting.length) return 0;
  const printIds: string[] = [];
  const supporting = await supportingFilesField();
  for (const item of waiting) {
    const scope = item.scope === "designer" || item.scope === "all" ? item.scope : "url";
    const include = item.include_supporting_files ?? supporting.include_supporting_files;
    let files: MakeronlineSignedFile[];
    try {
      files = await resolveMakeronlineFiles(tabId, item.url, scope, { include });
    } catch (err) {
      // Not the model's fault: it waits for the next run as it is.
      if (err instanceof RunStoppedError) break;
      const error = err instanceof Error ? err.message : await backgroundText("makeronlineCouldNotSignFiles");
      await apiCall("POST", `/import/${MANIFESTS.makeronline.id}/waiting/${item.id}/failed`, { error }).catch(
        () => undefined,
      );
      if (err instanceof SigningBlockedError) break;
      continue;
    }
    try {
      const started = await apiCall<Print | { task_id: string }>(
        "POST",
        `/import/${MANIFESTS.makeronline.id}/waiting/${item.id}?async=1`,
        { files, ...supporting },
      );
      const print = "task_id" in started ? await pollTask(started.task_id) : started;
      if (print?.id) {
        printIds.push(print.id);
        if (print.import_outcome !== "already_imported")
          await recordRecentImport(print, null, item.url).catch(() => undefined);
      }
    } catch {
      // The instance recorded why.
    }
  }
  if (printIds.length) {
    await apiCall("POST", "/import/summary", {
      source_url: `${SITE}/`,
      total: waiting.length,
      print_ids: printIds,
    }).catch(() => undefined);
  }
  return printIds.length;
}

/** A single page's import: the files it needs, signed here, then imported like any other model. */
export async function importMakeronlineModel(
  tabId: number,
  payload: { url: string; scope: "url" | "designer" | "all"; collectionId: string | null; title: string | null },
): Promise<Print | null> {
  const { include_supporting_files: include } = await supportingFilesField();
  const files = await resolveMakeronlineFiles(tabId, payload.url, payload.scope, { puzzles: true, include });
  return importSingle({ url: payload.url, collectionId: payload.collectionId, title: payload.title, files });
}

export const makeronlineHandlers: Partial<Handlers<BackgroundMessages>> = {
  IMPORT_MAKERONLINE_MODEL: (payload, sender) => importMakeronlineModel(senderTabId(sender), payload),
  RUN_MAKERONLINE_WAITING: (_payload, sender) => runWaitingImports(senderTabId(sender)),
  SIGN_MAKERONLINE_FILE: (payload, sender) => signMakeronlineFile(senderTabId(sender), payload),
  WATCH_MAKERONLINE_PICK: (_payload, sender) => watchMakeronlinePick(senderTabId(sender)),
};
