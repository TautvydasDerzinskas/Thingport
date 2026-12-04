// Thingport's sign-in with the user's own Thingiverse app ends on thingiverse.com: Thingiverse sends the browser to the
// app's Callback URL with the token in the address's fragment. Read before the page's own scripts can change the
// address, and only for a sign-in Thingport started, by its state.

import type { BackgroundMessages } from "../../shared/messages";
import { THINGIVERSE_STATE_PREFIX, thingiverseSignInFrom } from "./urls.generated";

type Message = { type: "SAVE_THINGIVERSE_SIGN_IN"; payload: BackgroundMessages["SAVE_THINGIVERSE_SIGN_IN"]["payload"] };

export function catchThingportSignIn(href: string): void {
  const signIn = href.includes("#") ? thingiverseSignInFrom(href) : null;
  if (!signIn?.state?.startsWith(THINGIVERSE_STATE_PREFIX)) return;
  // Sent bare, not with shared/messages' send: that would bring Grab's text into this script, which runs before paint.
  const message: Message = { type: "SAVE_THINGIVERSE_SIGN_IN", payload: { token: signIn.token, state: signIn.state } };
  void chrome.runtime.sendMessage(message).catch(() => undefined);
}
