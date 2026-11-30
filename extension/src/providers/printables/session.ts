// The user's Printables sign-in, which only publishing needs: the auth.access_token cookie (a token of about two hours,
// sent as a Bearer token), sent on whenever the browser's changes. Only the browser can renew it, as printables.com
// does: while a run of the instance's waits for a fresh one, background.ts renews it here.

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
