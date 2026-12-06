// What a Redpah model page can tell of the signed-in user: whether a paid model is theirs, which the site's own API
// answers for the token it keeps in page storage.

import { MANIFESTS } from "../index.generated";
import { parseRedpahModelUrl } from "./urls.generated";

/** The site's sign-in, which its pages keep in their storage; null for a visitor. */
function storedToken(): string | null {
  try {
    return localStorage.getItem("redpah_auth_token");
  } catch {
    return null;
  }
}

/** A paid model the signed-in user hasn't bought. A visitor's never blocks, nor does one it can't tell about: the
 *  import says what it needs then. */
export async function isUnboughtRedpahModel(url: string): Promise<boolean> {
  const productId = parseRedpahModelUrl(url)?.productId;
  const token = storedToken();
  if (!productId || !token) return false;
  try {
    // The panel waits on this to show the import button, so an answer that stalls doesn't block it.
    const res = await fetch(`${MANIFESTS.redpah.endpoints.api}/product/${productId}`, {
      headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
      credentials: "omit",
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return false;
    const model = ((await res.json()) as { data?: { price?: unknown; purchased?: unknown } }).data;
    return typeof model?.price === "number" && model.price > 0 && model.purchased !== true;
  } catch {
    return false;
  }
}
