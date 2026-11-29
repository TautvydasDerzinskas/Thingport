// The user's Printables sign-in, which only publishing needs: the auth.access_token cookie (a token of about two hours,
// sent as a Bearer token), sent on whenever the browser's changes. Only the browser can renew it, as printables.com
// does: while a run of the instance's waits for a fresh one, background.ts renews it here.

import type { SessionSource } from "../../background/sessionSync";
import { getPrintablesToken } from "./background";

const JWT = /^eyJ[\w-]+\.eyJ[\w-]+\.[\w-]+$/;

export const printablesSession: SessionSource = {
  slot: "publish",
  async read() {
    const token = await getPrintablesToken();
    if (!token || !JWT.test(token)) return null;
    return { value: token, body: { token } };
  },
  signedOut: { token: null },
};
