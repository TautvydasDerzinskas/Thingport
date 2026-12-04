// The user's YouMagine sign-in, which downloads its files and reads their wishlist: Rails' session, kept whole in its
// cookie, which the site issues anew with every answer. A visitor gets a session cookie too, so it's only read from a
// signed-in page (see providers/youmagine/content.ts), and sent on when it changes.

import type { SessionSource } from "../../background/sessionSync";
import { MANIFESTS } from "../index.generated";

const { youmagine } = MANIFESTS;

export const youmagineSession: SessionSource = {
  async read() {
    const name = youmagine.sessionCookies.session;
    // A lookup that fails throws on, so the sync takes it as unreadable rather than signed out.
    const value = (await chrome.cookies.get({ url: youmagine.site, name }))?.value;
    if (!value) return null;
    const cookie = `${name}=${value}`;
    // Its cookie is encrypted, saying nothing of whose it is; the instance asks the site.
    return { value: cookie, body: { session: cookie }, userId: null };
  },
  signedOut: { session: null },
};
