import { useEffect, useState } from "react";
import type { Season } from "../utils/season";

// Each season's overlay is named after it, in lower case; only today's is loaded. As text, so its Thingport green
// can take the accent too; the colours it dresses the mark in, like Šaltibarščių diena's pink, stay its own.
const OVERLAYS = import.meta.glob<string>("../assets/logos/seasonal/*.svg", { query: "?raw", import: "default" });

/** `season`'s overlay as SVG text once loaded; null until then, on an ordinary day, and on April Fools' (none). */
export function useSeasonalOverlay(season: Season | null | undefined): string | null {
  const [loaded, setLoaded] = useState<{ season: Season; svg: string } | null>(null);

  useEffect(() => {
    const load = season && OVERLAYS[`../assets/logos/seasonal/${season.toLowerCase()}.svg`];
    if (!load) return;
    let active = true;
    void load().then((svg) => active && setLoaded({ season, svg }));
    return () => {
      active = false;
    };
  }, [season]);

  return loaded && loaded.season === season ? loaded.svg : null;
}
