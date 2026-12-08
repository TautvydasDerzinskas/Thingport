// A Thing read from thingiverse.com's own API in the user's tab, as its pages read it. Only there is an NSFW Thing
// shown to the account signed in on the site, and that API turns away anything but a browser on the site, so the
// instance can't ask it. background.ts runs readThingInPage there with chrome.scripting (world: "MAIN"), so it must
// stand on its own: no imports, nothing from outside it but its arguments.

/** `signedIn`: whether the tab had a sign-in to send. */
export type ThingAnswer = { status: number; data: unknown; signedIn: boolean } | { failed: string };

/** Runs in the page itself (world: "MAIN"). Asks `apiBase` for the Thing with the sign-in the site keeps in its
 *  localStorage under `tokenKey`, as its own pages do; without one, as nobody. Only on `host`, over https. */
export async function readThingInPage(
  apiBase: string,
  thingId: string,
  tokenKey: string,
  host: string,
): Promise<ThingAnswer> {
  try {
    if (location.protocol !== "https:" || location.hostname !== host) return { failed: location.hostname };
    let token = "";
    try {
      // Kept as the bare token, JSON-quoted, or in a JSON envelope with the token as its `data`.
      const stored = (localStorage.getItem(tokenKey) ?? "").trim();
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(stored);
      } catch {
        parsed = null;
      }
      const data =
        typeof parsed === "string"
          ? parsed
          : parsed && typeof parsed === "object"
            ? (parsed as { data?: unknown }).data
            : stored;
      token = typeof data === "string" ? data.trim() : "";
    } catch {
      token = "";
    }
    const res = await fetch(`${apiBase}/things/${encodeURIComponent(thingId)}`, {
      headers: { Accept: "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      credentials: "include",
    });
    let data: unknown = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    return { status: res.status, data, signedIn: Boolean(token) };
  } catch (err) {
    return { failed: err instanceof Error ? err.message : String(err) };
  }
}
