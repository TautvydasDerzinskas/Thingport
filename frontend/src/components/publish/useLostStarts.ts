import { useCallback, useEffect, useRef, useState } from "react";
import { UnauthorizedError } from "../../api/client";
import { publishApi, type PublishJob } from "../../api/publish";
import type { SiteLink } from "../../api/prints";
import { isOpenJob, lostRunOf } from "./publishSteps";

type Handlers = {
  /** A run of the site's: the one the start made, found, or read whole once it ended. Shown unless another one is. */
  onRun: (site: string, run: PublishJob) => void;
  /** The start made no run: its refusal. */
  onRefused: (site: string, code: string) => void;
  onLinksChanged: (links: SiteLink[]) => void;
  onUnauthorized?: () => void;
};

/** The record without the site's entry. */
const without = (record: Record<string, string>, site: string) => {
  const next = { ...record };
  delete next[site];
  return next;
};

/**
 * Starts whose answer didn't come, followed until it's known what they made: the run, found among the model's runs (one
 * that ended read whole, for the model's links it hands back), else the start's refusal. A look that fails says neither:
 * it's tried again, less often each time, and meanwhile the start is neither refused nor sent again. `seen` holds the
 * runs there were as the dialog opened.
 */
export function useLostStarts(printId: string, seen: { readonly current: ReadonlySet<string> }, handlers: Handlers) {
  const handlersRef = useRef(handlers);
  useEffect(() => {
    handlersRef.current = handlers;
  });
  // By site: the refusal of each start not known yet; the id of each run it made that ended and isn't read whole yet.
  const [lost, setLost] = useState<Record<string, string>>({});
  const [unread, setUnread] = useState<Record<string, string>>({});
  // Counts the looks made, so the next is set after each, and those that failed in a row.
  const [looks, setLooks] = useState({ done: 0, failed: 0 });

  /** True once it's known, false where the look failed (it's looked at again), null signed out (nothing more is). */
  const readEnded = useCallback(async (site: string, id: string): Promise<boolean | null> => {
    try {
      const run = await publishApi.job(id);
      handlersRef.current.onRun(site, run);
      if (run.site_links) handlersRef.current.onLinksChanged(run.site_links);
      setUnread((prev) => (prev[site] === id ? without(prev, site) : prev));
      return true;
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        handlersRef.current.onUnauthorized?.();
        return null;
      }
      return false;
    }
  }, []);

  const recover = useCallback(
    async (site: string, code: string): Promise<boolean | null> => {
      let found: PublishJob | null;
      try {
        found = lostRunOf(await publishApi.jobs(printId), site, seen.current);
      } catch (err) {
        if (err instanceof UnauthorizedError) {
          handlersRef.current.onUnauthorized?.();
          return null;
        }
        setLost((prev) => ({ ...prev, [site]: code }));
        return false;
      }
      if (!found) {
        setLost((prev) => without(prev, site));
        handlersRef.current.onRefused(site, code);
        return true;
      }
      handlersRef.current.onRun(site, found);
      if (isOpenJob(found)) {
        setLost((prev) => without(prev, site));
        return true;
      }
      // Waiting on its read from here: never neither, so a dialog kept for it isn't let go part way.
      setUnread((prev) => ({ ...prev, [site]: found.id }));
      setLost((prev) => without(prev, site));
      return readEnded(site, found.id);
    },
    [printId, seen, readEnded],
  );

  const key = JSON.stringify([lost, unread]);
  useEffect(() => {
    const due = [
      ...Object.entries(lost).map(
        ([site, code]) =>
          () =>
            recover(site, code),
      ),
      ...Object.entries(unread).map(
        ([site, id]) =>
          () =>
            readEnded(site, id),
      ),
    ];
    if (!due.length) return;
    let live = true;
    const timer = setTimeout(
      () => {
        void Promise.all(due.map((look) => look())).then((answers) => {
          if (!live || answers.includes(null)) return;
          setLooks((prev) => ({ done: prev.done + 1, failed: answers.every(Boolean) ? 0 : prev.failed + 1 }));
        });
      },
      Math.min(2_500 * 2 ** looks.failed, 60_000),
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // key stands for what's left to look at, looks.done for each look made.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, looks.done]);

  return { recover, lost, unread };
}
