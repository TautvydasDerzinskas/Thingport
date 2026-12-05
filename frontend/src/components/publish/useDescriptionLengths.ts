import { useEffect, useState } from "react";
import { publishApi, type DescriptionLengths } from "../../api/publish";
import { useDebouncedValue } from "../../hooks/useDebouncedValue";

const NONE: DescriptionLengths = { html: 0, markdown: 0, text: 0 };

/**
 * A description's length as each kind of site counts it, measured by the server as the publish route measures it, a
 * moment after typing stops. Only ever the measure of the text as it is now: undefined while that is being measured,
 * null where no site counts it other than as typed (`wanted` false) or the server couldn't measure it, so the length
 * as typed stands in.
 */
export function useDescriptionLengths(description: string, wanted: boolean): DescriptionLengths | null | undefined {
  const settled = useDebouncedValue(description, 300);
  const [answer, setAnswer] = useState<{ text: string; lengths: DescriptionLengths | null } | null>(null);
  // Answered for this text already, measured or not: asked again only once it changes.
  const known = answer?.text === settled;
  useEffect(() => {
    if (!wanted || !settled.trim() || known) return;
    // An older answer arriving after a newer ask is let go.
    let live = true;
    publishApi
      .descriptionLengths(settled)
      .then((lengths) => live && setAnswer({ text: settled, lengths }))
      .catch(() => live && setAnswer({ text: settled, lengths: null }));
    return () => {
      live = false;
    };
  }, [settled, wanted, known]);
  if (!wanted) return null;
  if (!description.trim()) return NONE;
  return answer?.text === description ? answer.lengths : undefined;
}
