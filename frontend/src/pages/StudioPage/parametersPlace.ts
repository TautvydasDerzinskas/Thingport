// What the page keeps of the Parameters panel for it to outlast moving: where an unpinned one goes as the view crosses
// the width it floats from (a phone's view is too small to float it over, so there it's a tab beside Properties and
// Print), and the parameter being added in it.

import type { ParameterUnit } from "../../studio/expressions";

export type RightTab = "properties" | "print" | "parameters";

/** A parameter being added, as typed so far. The page keeps it, so it outlasts the panel moving. */
export type ParameterDraft = { name: string; value: string; unit: ParameterUnit | null };
/** A draft just opened, or emptied by an add: a new parameter starts in the design's units (unit null). */
export const EMPTY_PARAMETER_DRAFT: ParameterDraft = { name: "", value: "", unit: null };

/** Open floating over the view; the right panel's tab, and whether that panel is unfolded. */
export type ParametersPlace = { open: boolean; rightTab: RightTab; panelOpen: boolean };

/**
 * The place an unpinned Parameters panel moves to as the view crosses the width it floats from. Open floating, it's
 * the tab shown on the narrower view; shown as that tab, it floats open on the wider one. Closed, it stays closed.
 */
export function parametersAcross(canFloat: boolean, place: ParametersPlace): ParametersPlace {
  const away = place.rightTab === "parameters" ? "properties" : place.rightTab;
  if (canFloat) return { ...place, open: place.panelOpen && place.rightTab === "parameters", rightTab: away };
  if (place.open) return { open: false, rightTab: "parameters", panelOpen: true };
  return { ...place, rightTab: away };
}
