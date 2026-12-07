import { useEffect, useState } from "react";
import { seasonDaysFor, type SeasonDays } from "../utils/season";

type Page = Pick<Document, "addEventListener" | "removeEventListener" | "visibilityState">;

/**
 * Calls `onDay` just after each local midnight, and whenever the page is shown again: a timer can't be trusted across
 * a laptop's sleep or a tab put in the background. Returns the stop.
 */
export function watchLocalDay(onDay: () => void, page: Page = document): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    clearTimeout(timer);
    const now = new Date();
    // A second past midnight, so the new day is the one read.
    const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1);
    timer = setTimeout(() => {
      onDay();
      schedule();
    }, next.getTime() - now.getTime());
  };
  const onShown = () => {
    if (page.visibilityState !== "visible") return;
    onDay();
    schedule();
  };
  schedule();
  page.addEventListener("visibilitychange", onShown);
  return () => {
    clearTimeout(timer);
    page.removeEventListener("visibilitychange", onShown);
  };
}

const sameDays = (a: SeasonDays | null, b: SeasonDays | null) =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.season === b.season &&
    a.first.getTime() === b.first.getTime() &&
    a.last.getTime() === b.last.getTime());

/** Today's season and its days, read again when the local day changes; null on an ordinary day. */
export function useTodaysSeason(): SeasonDays | null {
  const [today, setToday] = useState(() => seasonDaysFor(new Date()));
  useEffect(
    () =>
      watchLocalDay(() =>
        setToday((was) => {
          const now = seasonDaysFor(new Date());
          return sameDays(was, now) ? was : now;
        }),
      ),
    [],
  );
  return today;
}
