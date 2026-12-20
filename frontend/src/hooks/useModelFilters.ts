import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { LICENSE_ACTIONS, type LicenseAction, type PrintSource, printsApi } from "../api/prints";

export type ModelFilters = ReturnType<typeof useModelFilters>;

/** The filters behind a model list's filter button, in the URL so a narrowed list can be linked to and comes back
 *  on reload, as the sort order does. */
export function useModelFilters() {
  const [searchParams, setSearchParams] = useSearchParams();

  // Only the models that came with the script they were generated from -- "Generative models" in the filters.
  const generative = searchParams.get("generative") === "1";
  const setGenerative = useCallback(
    (on: boolean) =>
      setSearchParams((prev) => {
        const next = new URLSearchParams(prev);
        if (on) next.set("generative", "1");
        else next.delete("generative");
        return next;
      }),
    [setSearchParams],
  );

  // The sites turned off. What to hide rather than what to show, so a site the library gains later is listed from
  // the start rather than arriving already filtered out.
  const hiddenParam = searchParams.get("hideProviders") ?? "";
  const hiddenProviders = useMemo(() => hiddenParam.split(",").filter(Boolean), [hiddenParam]);
  const setHiddenProviders = useCallback(
    (next: string[]) =>
      setSearchParams((prev) => {
        const params = new URLSearchParams(prev);
        if (next.length) params.set("hideProviders", next.join(","));
        else params.delete("hideProviders");
        return params;
      }),
    [setSearchParams],
  );

  // What the licence must allow, and whether models with none are left out: narrowing switches, so what's kept is what's
  // on.
  const allowsParam = searchParams.get("licenseAllows") ?? "";
  const licenseAllows = useMemo(
    () => LICENSE_ACTIONS.filter((action) => allowsParam.split(",").includes(action)),
    [allowsParam],
  );
  const setLicenseAllows = useCallback(
    (next: LicenseAction[]) =>
      setSearchParams((prev) => {
        const params = new URLSearchParams(prev);
        if (next.length) params.set("licenseAllows", next.join(","));
        else params.delete("licenseAllows");
        return params;
      }),
    [setSearchParams],
  );
  const licensed = searchParams.get("licensed") === "1";
  const setLicensed = useCallback(
    (on: boolean) =>
      setSearchParams((prev) => {
        const params = new URLSearchParams(prev);
        if (on) params.set("licensed", "1");
        else params.delete("licensed");
        return params;
      }),
    [setSearchParams],
  );

  // Printed or never printed; neither when the param is absent.
  const printedParam = searchParams.get("printed");
  const printed = printedParam === "1" ? true : printedParam === "0" ? false : undefined;
  const setPrinted = useCallback(
    (next: boolean | undefined) =>
      setSearchParams((prev) => {
        const params = new URLSearchParams(prev);
        if (next === undefined) params.delete("printed");
        else params.set("printed", next ? "1" : "0");
        return params;
      }),
    [setSearchParams],
  );

  const clear = useCallback(
    () =>
      setSearchParams((prev) => {
        const params = new URLSearchParams(prev);
        params.delete("generative");
        params.delete("hideProviders");
        params.delete("licenseAllows");
        params.delete("licensed");
        params.delete("printed");
        return params;
      }),
    [setSearchParams],
  );

  return {
    generative,
    setGenerative,
    hiddenProviders,
    setHiddenProviders,
    licenseAllows,
    setLicenseAllows,
    licensed,
    setLicensed,
    printed,
    setPrinted,
    clear,
    /** How many of the filters are narrowing the list, for the button's badge. */
    active:
      (generative ? 1 : 0) +
      (hiddenProviders.length ? 1 : 0) +
      licenseAllows.length +
      (licensed ? 1 : 0) +
      (printed === undefined ? 0 : 1),
  };
}

/** The sites the library holds models from, most first, for the filters' list of sites. Fetched again whenever
 *  `refreshKey` changes. */
export function useLibrarySources(refreshKey: unknown, onError?: (err: unknown) => void) {
  const [sources, setSources] = useState<PrintSource[]>([]);
  const onErrorRef = useRef(onError);
  useEffect(() => {
    onErrorRef.current = onError;
  });

  useEffect(() => {
    // An answer belonging to an older library is dropped rather than written over the newer list of sites:
    // two requests a refresh apart can land out of order.
    let current = true;
    (async () => {
      try {
        const next = await printsApi.sources();
        if (current) setSources(next);
      } catch (err) {
        // The filter falls back to listing no sites; the list itself is unaffected.
        if (current) onErrorRef.current?.(err);
      }
    })();
    return () => {
      current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refreshKey only says when to fetch again
  }, [refreshKey]);

  return sources;
}
