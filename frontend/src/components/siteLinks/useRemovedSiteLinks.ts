import { useCallback, useRef } from "react";
import type { Print } from "../../api/prints";
import { withoutRemovedLinks } from "./sites";

/** The links removed on the model's page, past which every answer it takes is read (withoutRemovedLinks). */
export function useRemovedSiteLinks() {
  const removed = useRef(new Set<string>());
  const remember = useCallback((linkId: string) => {
    removed.current.add(linkId);
  }, []);
  const withoutRemoved = useCallback((print: Print) => withoutRemovedLinks(print, removed.current), []);
  return { remember, withoutRemoved };
}
