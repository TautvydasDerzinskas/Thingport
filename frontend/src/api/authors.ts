import i18next from "i18next";
import { authHeaders } from "../utils/auth";
import type { AuthUser } from "./auth";
import { apiBase, assertOk, readErrorMessage, UnauthorizedError } from "./client";
import type { Author } from "./prints";

export type { Author };

export type AuthorPatch = {
  name?: string | null;
  bio?: string | null;
  links?: string[];
};

/** The author as saved. `license_sync_failed`: the name was saved, but some of their models' LICENSE.txt still name
 *  them as before; `retryLicenseFiles` retries those. */
export type SavedAuthor = Author & { license_sync_failed: boolean };

/** The author isn't there, as the server says: deleted with their last model, as one nobody edited is. */
export class AuthorNotFoundError extends Error {
  constructor() {
    super("Author not found");
    this.name = "AuthorNotFoundError";
  }
}

/** The server answered a save with a refusal: its message says why. Anything else thrown on a save (the request never
 *  reaching it) is the browser's, in the browser's words, and is better shown as the translated "couldn't save". */
export class AuthorSaveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthorSaveError";
  }
}

const saveRefused = async (res: Response) =>
  new AuthorSaveError(await readErrorMessage(res, i18next.t("author.editAuthor.saveFailed", { ns: "models" })));

export const authorsApi = {
  get: async (id: string): Promise<Author> => {
    const res = await fetch(`${apiBase()}/author/${id}`, { headers: authHeaders() });
    // Only the server's own answer: a 404 a proxy gave is a read that failed, like any other.
    if (res.status === 404) {
      const body: unknown = await res
        .clone()
        .json()
        .catch(() => null);
      if ((body as { code?: unknown } | null)?.code === "AUTHOR_NOT_FOUND") throw new AuthorNotFoundError();
    }
    assertOk(res, "Failed to load author");
    return res.json();
  },

  myLinks: async (): Promise<Author[]> => {
    const res = await fetch(`${apiBase()}/me/author-links`, { headers: authHeaders() });
    assertOk(res, "Failed to load linked authors");
    return res.json();
  },

  /** Throws on the backend's uniqueness rules, which the UI already hides the button for. */
  link: async (id: string): Promise<{ author: Author; user: AuthUser }> => {
    const res = await fetch(`${apiBase()}/author/${id}/link`, { method: "POST", headers: authHeaders() });
    if (res.status === 401) throw new UnauthorizedError();
    if (!res.ok) throw new Error(await readErrorMessage(res, "Failed to link author"));
    return res.json();
  },

  update: async (id: string, patch: AuthorPatch): Promise<SavedAuthor> => {
    const res = await fetch(`${apiBase()}/author/${id}`, {
      method: "PATCH",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(patch),
    });
    if (res.status === 401) throw new UnauthorizedError();
    if (!res.ok) throw await saveRefused(res);
    return res.json();
  },

  /** Rewrites the author's LICENSE.txt files from the name stored now, saving nothing: a name saved since by someone
   *  else stands. */
  retryLicenseFiles: async (id: string): Promise<SavedAuthor> => {
    const res = await fetch(`${apiBase()}/author/${id}/license-files`, { method: "POST", headers: authHeaders() });
    if (res.status === 401) throw new UnauthorizedError();
    if (!res.ok) throw await saveRefused(res);
    return res.json();
  },
};
