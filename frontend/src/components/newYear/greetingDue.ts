// Whether to ask the server for the New Year greeting: it keeps who's been greeted, so this only spares it the asking.

const KEY = "thingport.newYearGreeted";

/** The year to ask about: this one, while it's January by this browser's clock and `userId` isn't known to have been
 *  greeted. */
export function greetingDue(userId: string, now: Date, storage: Pick<Storage, "getItem"> | null): number | null {
  if (now.getMonth() !== 0) return null;
  const year = now.getFullYear();
  try {
    return storage?.getItem(`${KEY}.${userId}`) === String(year) ? null : year;
  } catch {
    return year;
  }
}

export function rememberGreeted(userId: string, year: number, storage: Pick<Storage, "setItem"> | null): void {
  try {
    storage?.setItem(`${KEY}.${userId}`, String(year));
  } catch {
    // Full or blocked: the server says so next time.
  }
}
