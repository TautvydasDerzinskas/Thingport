// The user's Printables sign-in, which a model's files and publishing need: the auth.access_token cookie (a token of
// about two hours, sent as a Bearer token), sent on from a signed-in page (content.ts) and whenever the browser's
// changes (background.ts checks every ten minutes). Only the browser can renew it, as printables.com does: while the
// instance wants a fresh one, background.ts renews it here.

import type { SessionSource } from "../../background/sessionSync";
import { MANIFESTS } from "../index.generated";

const { printables } = MANIFESTS;

const JWT = /^eyJ[\w-]+\.eyJ[\w-]+\.[\w-]+$/;

export const printablesSession: SessionSource = {
  slot: "publish",
  async read() {
    let token: string | undefined;
    try {
      token = (await chrome.cookies.get({ url: printables.site, name: printables.sessionCookies.token }))?.value;
    } catch {
      // A lookup that failed says nothing of the sign-in: what was sent before stays.
      return undefined;
    }
    if (!token || !JWT.test(token)) return null;
    return { value: token, body: { token } };
  },
  signedOut: { token: null },
};
