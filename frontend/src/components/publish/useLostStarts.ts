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
  onLinksChanged: (links: SiteLink[], revision?: number) => void;
  onUnauthorized?: () => void;
};

/** The record without the site's entry. */
const without = <T>(record: Record<string, T>, site: string) => {
  const next = { ...record };
  delete next[site];
  return next;
};

/**
 * Starts whose answer didn't come, followed until it's known what they made: the run, found among the model's runs (one
 * that ended read whole, for the model's links it hands back), else the start's refusal. A look that fails says neither:
 * it's tried again, less often each time, and meanwhile the start is neither refused nor sent again.
 */
export function useLostStarts(printId: string, handlers: Handlers) {
  const handlersRef = useRef(handlers);
  useEffect(() => {
    handlersRef.current = handlers;
  });
  // By site: each start not known yet, its refusal and the runs there were before it; the id of each run one made that
  // ended and isn't read whole yet.
  const [lost, setLost] = useState<Record<string, { code: string; before: string[] }>>({});
  const [unread, setUnread] = useState<Record<string, string>>({});
  // Counts the looks made, so the next is set after each, and those that failed in a row.
  const [looks, setLooks] = useState({ done: 0, failed: 0 });
  // The newest look at each site: an older one that answers after it is let go, saying nothing.
  const newest = useRef<Record<string, number>>({});
  const beginLook = (site: string) => {
    const n = (newest.current[site] ?? 0) + 1;
    newest.current[site] = n;
    return () => newest.current[site] !== n;
  };

  /** True once it's known (or overtaken by a newer look), false where the look failed (it's looked at again), null
   *  signed out (nothing more is). */
  const readEnded = useCallback(async (site: string, id: string): Promise<boolean | null> => {
    const overtaken = beginLook(site);
    try {
      const run = await publishApi.job(id);
      if (overtaken()) return true;
      handlersRef.current.onRun(site, run);
      if (run.site_links) handlersRef.current.onLinksChanged(run.site_links, run.site_links_revision);
      setUnread((prev) => (prev[site] === id ? without(prev, site) : prev));
      return true;
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        handlersRef.current.onUnauthorized?.();
        return null;
      }
      return overtaken();
    }
  }, []);

  /** `before`: the runs there were as the start was asked for, any the dialog shows among them, kept for every look at
   *  it: only a run not among them is one it made, whatever's read of the runs meanwhile. */
  const recover = useCallback(
    async (site: string, code: string, before: ReadonlySet<string>): Promise<boolean | null> => {
      const overtaken = beginLook(site);
      let found: PublishJob | null;
      try {
        found = lostRunOf(await publishApi.jobs(printId), site, before);
      } catch (err) {
        if (err instanceof UnauthorizedError) {
          handlersRef.current.onUnauthorized?.();
          return null;
        }
        if (overtaken()) return true;
        setLost((prev) => ({ ...prev, [site]: { code, before: [...before] } }));
        return false;
      }
      if (overtaken()) return true;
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
    [printId, readEnded],
  );

  const key = JSON.stringify([lost, unread]);
  useEffect(() => {
    const due = [
      ...Object.entries(lost).map(
        ([site, { code, before }]) =>
          () =>
            recover(site, code, new Set(before)),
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
