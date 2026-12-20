import { useCallback, useState } from "react";
import { useTheme } from "@mui/material/styles";
import useMediaQuery from "@mui/material/useMediaQuery";
import { DEFAULT_LAYOUT, layoutFromEarlier, parseLayout, type PanelLayout } from "./panelLayout";

// Studio's panel layout as this browser keeps it.

const LAYOUT_KEY = "thingport_studio_layout";
/** What was kept before panels moved: read once into the layout, then let go. */
const EARLIER_KEYS = {
  panels: "thingport_studio_panels",
  rightTab: "thingport_studio_right_tab",
  parametersPinned: "thingport_studio_parameters_pinned",
};

function storedLayout(phone: boolean): PanelLayout {
  try {
    const kept = parseLayout(JSON.parse(window.localStorage.getItem(LAYOUT_KEY) ?? "null"));
    if (kept) return kept;
    const panels = window.localStorage.getItem(EARLIER_KEYS.panels);
    const rightTab = window.localStorage.getItem(EARLIER_KEYS.rightTab);
    const parametersPinned = window.localStorage.getItem(EARLIER_KEYS.parametersPinned);
    if (panels === null && rightTab === null && parametersPinned === null) return DEFAULT_LAYOUT;
    let earlier: unknown = null;
    try {
      earlier = JSON.parse(panels ?? "null");
    } catch {
      // Unreadable: those panels show, as they did.
    }
    const layout = layoutFromEarlier({ panels: earlier, rightTab, parametersPinned, phone });
    window.localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout));
    for (const key of Object.values(EARLIER_KEYS)) window.localStorage.removeItem(key);
    return layout;
  } catch {
    return DEFAULT_LAYOUT;
  }
}

/** The layout, and a change to it that this browser keeps; a change is a function of the layout as it is then. */
export function useStudioPanels() {
  // Read once, for what was kept from before panels moved: Parameters was a tab unpinned on a phone.
  const phone = !useMediaQuery(useTheme().breakpoints.up("md"), { noSsr: true });
  const [layout, setLayout] = useState(() => storedLayout(phone));
  const change = useCallback((next: (layout: PanelLayout) => PanelLayout) => {
    setLayout((prev) => {
      const changed = next(prev);
      if (changed === prev) return prev;
      try {
        window.localStorage.setItem(LAYOUT_KEY, JSON.stringify(changed));
      } catch {
        // Not kept for the next visit, but it changes now.
      }
      return changed;
    });
  }, []);
  return [layout, change] as const;
}
