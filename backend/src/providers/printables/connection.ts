import { z } from "zod";
import { HttpError } from "../../utils/fileUtils";
import { parseBody } from "../../utils/validate";
import type { ConnectionSlot } from "../types";
import manifest from "./manifest.generated";
import {
  clearPrintablesSessionIf,
  expiryOf,
  printablesAccessToken,
  printablesConnectionState,
  printablesWanted,
  setPrintablesSession,
} from "./session";

// `token`: the access token, or a Cookie header with auth.access_token in it.
const schema = z.object({ token: z.string().max(20_000).nullable(), verify: z.boolean().optional() });

const JWT = /eyJ[\w-]+\.eyJ[\w-]+\.[\w-]+/;

/** The access token out of what was given: Grab's field, or a Cookie header pasted by hand. */
function tokenOf(raw: string | null): string | null {
  const text = raw ?? "";
  const cookie = /(?:^|;\s*)auth\.access_token=([^;\s]+)/.exec(text)?.[1] ?? null;
  return cookie ?? JWT.exec(text)?.[0] ?? null;
}

/** The user's Printables account, by the token: null when Printables turns it down. */
async function checkToken(token: string): Promise<"ok" | "rejected" | "unreachable"> {
  try {
    const res = await fetch(manifest.endpoints.graphql, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: manifest.site, Authorization: `Bearer ${token}` },
      body: JSON.stringify({ query: "{ me { id } }" }),
      signal: AbortSignal.timeout(20_000),
    });
    if (res.status === 401 || res.status === 403) return "rejected";
    // Any other failure is Printables not answering, not an answer about the token.
    if (!res.ok) return "unreachable";
    const body = (await res.json().catch(() => null)) as {
      data?: { me?: { id?: unknown } | null };
      errors?: unknown;
    } | null;
    if (body?.data?.me?.id) return "ok";
    // It turns a token down with a 401, above: an answer with errors, or none it can read, says nothing of the token.
    if (!body || (Array.isArray(body.errors) && body.errors.length)) return "unreachable";
    return "rejected";
  } catch {
    return "unreachable";
  }
}

/** The sign-in a model's files and publishing to Printables need: the access token Thingport Grab sends whenever the
 *  browser's changes, and renews in the browser while Thingport wants one (`wanted`). A fresh one lets a waiting run go
 *  on at once. */
export const printablesConnection: ConnectionSlot = {
  status: async (userId) => ({
    status: await printablesConnectionState(userId),
    wanted: await printablesWanted(userId),
  }),
  async save(userId, raw) {
    const body = parseBody(schema, raw);
    const token = tokenOf(body.token);
    if (body.token?.trim() && !token) {
      throw new HttpError(
        422,
        "That doesn't look like a Printables sign-in: paste the Cookie header of a signed-in printables.com request, with auth.access_token in it.",
      );
    }
    if (body.verify && token) {
      const check = (expiryOf(token) ?? 0) <= Date.now() ? "rejected" : await checkToken(token);
      if (check === "rejected") {
        throw new HttpError(
          422,
          "Printables didn't accept this sign-in: copy it again from a signed-in printables.com tab.",
        );
      }
      if (check === "unreachable") throw new HttpError(503, "Couldn't reach Printables to check this sign-in.");
    }
    const configured = await setPrintablesSession(userId, token);
    // A run waiting for it goes on now, not at its next look. Loaded here: the runner reaches this registry.
    if (await printablesAccessToken(userId)) {
      void import("../../services/publish")
        .then(({ wakeRunsWaitingForSignIn }) => wakeRunsWaitingForSignIn(userId, manifest.id))
        .catch(() => undefined);
    }
    return { configured };
  },
  // Grab saw the browser sign out: the token it sent goes, while it's still the one stored. One pasted in Thingport
  // since is someone's own choice, and stays.
  async signOut(userId, lastSent) {
    const sent = tokenOf(lastSent);
    if (sent) await clearPrintablesSessionIf(userId, sent);
    return { configured: (await printablesConnectionState(userId)) !== "disconnected" };
  },
};
