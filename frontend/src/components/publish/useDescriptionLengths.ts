import { useEffect, useState } from "react";
import { publishApi, type DescriptionLengths } from "../../api/publish";
import { useDebouncedValue } from "../../hooks/useDebouncedValue";

const NONE: DescriptionLengths = { html: 0, markdown: 0, text: 0 };

/**
 * A description's length as each kind of site counts it, measured by the server as the publish route measures it, a
 * moment after typing stops. Null until the first answer, and where no site counts it other than as typed (`wanted`
 * false); meanwhile the last answer stands, and one that failed leaves it so.
 */
export function useDescriptionLengths(description: string, wanted: boolean): DescriptionLengths | null {
  const settled = useDebouncedValue(description, 300);
  const [lengths, setLengths] = useState<DescriptionLengths | null>(null);
  const blank = !settled.trim();
  useEffect(() => {
    if (!wanted || blank) return;
    // An older answer arriving after a newer ask is let go.
    let live = true;
    publishApi
      .descriptionLengths(settled)
      .then((next) => live && setLengths(next))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [settled, wanted, blank]);
  if (!wanted) return null;
  return blank ? NONE : lengths;
}
