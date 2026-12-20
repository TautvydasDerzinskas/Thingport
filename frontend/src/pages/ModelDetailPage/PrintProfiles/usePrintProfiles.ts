import { useEffect, useMemo, useRef, useState } from "react";
import { UnauthorizedError } from "../../../api/client";
import { printsApi, type Print, type PrintProfile } from "../../../api/prints";

const POLL_MS = 1500;
// A read waits its turn behind other models' and asks each provider once; past this the page stops asking and keeps
// what it has, and the next visit picks up the rest.
const MAX_POLLS = 80;

function fromPlates(print: Print | null): Record<string, PrintProfile> {
  if (!print) return {};
  return Object.fromEntries(print.plates.flatMap((plate) => (plate.profile ? [[plate.id, plate.profile]] : [])));
}

/**
 * What the page follows while a model's profiles are read: the model and its plates while some wait or are being read,
 * else null. A change starts following again, as when Add files brings a 3MF to read, even while the page's copy still
 * says an earlier read is pending; a later copy with the same plates doesn't.
 */
export function profileReadKey(print: Print | null): string | null {
  if (!print || print.owner || !(print.profiles_pending || print.profiles_filling)) return null;
  return [print.id, ...print.plates.map((plate) => plate.id).toSorted()].join(" ");
}

/**
 * The model's print profiles, and whether they're still being read. An older import's are read the first time its
 * owner opens it: the page starts that and follows along, filling in names, times and filament without a reload.
 * Someone else's shared model shows what its owner's library has.
 */
export function usePrintProfiles(print: Print | null, onUnauthorized?: () => void) {
  // Tagged with their model, so another model's answer never shows here.
  const [state, setState] = useState<{
    printId: string;
    profiles: Record<string, PrintProfile>;
    filling: boolean;
  } | null>(null);
  const unauthorized = useRef(onUnauthorized);
  useEffect(() => {
    unauthorized.current = onUnauthorized;
  }, [onUnauthorized]);

  const printId = print?.id ?? null;
  const readKey = profileReadKey(print);
  const startPending = Boolean(print?.profiles_pending);

  useEffect(() => {
    if (!readKey || !printId) return;
    const id = printId;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let polls = 0;

    const settle = (profiles: Record<string, PrintProfile>, filling: boolean) => {
      if (cancelled) return;
      setState({ printId: id, profiles, filling: filling && polls < MAX_POLLS });
      if (filling && polls < MAX_POLLS) timer = setTimeout(() => void poll(), POLL_MS);
    };
    const fail = (err: unknown) => {
      if (cancelled) return;
      // Stopped, even when the first request is the one that failed: nothing shows as still loading.
      setState((prev) =>
        prev?.printId === id ? { ...prev, filling: false } : { printId: id, profiles: {}, filling: false },
      );
      if (err instanceof UnauthorizedError) unauthorized.current?.();
      // Otherwise the profiles stay as they are: what's missing is read on a later visit.
      else console.error(err);
    };
    const poll = async () => {
      polls++;
      try {
        const next = await printsApi.getProfiles(id);
        settle(next.profiles, next.filling);
      } catch (err) {
        fail(err);
      }
    };

    (async () => {
      try {
        const started = startPending ? await printsApi.fillProfiles(id) : await printsApi.getProfiles(id);
        settle(started.profiles, started.filling);
      } catch (err) {
        fail(err);
      }
    })();

    return () => {
      cancelled = true;
      clearTimeout(timer);
      // Once the model says it's all read, its own copy has the profiles, so nothing older stays over them.
      setState(null);
    };
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [readKey]);

  const initial = useMemo(() => fromPlates(print), [print]);
  const current = state?.printId === printId ? state : null;
  const profiles = useMemo(() => (current ? { ...initial, ...current.profiles } : initial), [current, initial]);
  return {
    profiles,
    filling: current ? current.filling : readKey !== null,
  };
}
