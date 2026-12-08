// The parameter being added in the Parameters panel, which the page keeps so it outlasts the panel moving between its
// places (beside a rail, over the view, floating).

import type { ParameterUnit } from "../../studio/expressions";

/** A parameter being added, as typed so far. The page keeps it, so it outlasts the panel moving. */
export type ParameterDraft = { name: string; value: string; unit: ParameterUnit | null };
/** A draft just opened, or emptied by an add: a new parameter starts in the design's units (unit null). */
export const EMPTY_PARAMETER_DRAFT: ParameterDraft = { name: "", value: "", unit: null };
