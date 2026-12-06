import { useState } from "react";
import { seasonDaysFor, type SeasonDays } from "../utils/season";

/** Today's season and its days, kept for as long as the page stays open; null on an ordinary day. */
export function useTodaysSeason(): SeasonDays | null {
  const [today] = useState(() => seasonDaysFor(new Date()));
  return today;
}
