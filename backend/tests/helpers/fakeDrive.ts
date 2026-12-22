import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";

// Google's sign-in and Drive for tests, in memory: the part backups use (services/backup/drive.ts), as Google's pages
// describe it. A sign-in is checked down to its PKCE challenge, and each client sees only the files it made.

export const CLIENT_ID = "1234-test.apps.googleusercontent.com";
export const CLIENT_SECRET = "GOCSPX-test-secret";
const SCOPE = "https://www.googleapis.com/auth/drive.file";
const FOLDER = "application/vnd.google-apps.folder";

export type DriveFile = {
  id: string;
  name: string;
  mimeType: string;
  parents: string[];
  appProperties: Record<string, string>;
  trashed: boolean;
  modified: number;
  data: Buffer;
};
export type DriveAsked = { method: string; path: string; query: URLSearchParams; range: string | undefined };

export class FakeDrive {
  readonly files = new Map<string, DriveFile>();
  readonly asked: DriveAsked[] = [];
  /** What's answered instead: a status and reason, or "drop" for a connection cut once the body came. */
  before: ((asked: DriveAsked) => { status: number; reason: string } | "drop" | void) | null = null;
  /** How much of an upload's part is taken, where not all. */
  takes: number | null = null;
  scope = SCOPE;
  signedOut = false;
  /** Names a listing doesn't show yet. */
  unlisted = new Set<string>();
  private readonly codes = new Map<string, string>();
  private tokens = new Set<string>();
  private readonly sessions = new Map<string, { file: DriveFile; size: number; data: Buffer }>();
  private clock = 0;
  private readonly server = http.createServer((req, res) => void this.answer(req, res));

  async start(): Promise<this> {
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    return this;
  }
  get address(): string {
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }
  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
  }
  reset(): void {
    for (const all of [this.files, this.codes, this.sessions]) all.clear();
    this.asked.length = 0;
    this.before = null;
    this.takes = null;
    this.scope = SCOPE;
    this.signedOut = false;
    this.unlisted.clear();
  }
  names(prefix = ""): string[] {
    return [...this.files.values()]
      .filter(({ name, mimeType }) => mimeType !== FOLDER && name.startsWith(prefix))
      .map(({ name }) => name)
      .toSorted();
  }
  folder(): DriveFile {
    return [...this.files.values()].find(({ mimeType }) => mimeType === FOLDER)!;
  }
  /** Allows access at the sign-in page, and gives the address the browser ends at. */
  allow(signIn: string): string {
    const query = new URL(signIn).searchParams;
    if (query.get("client_id") !== CLIENT_ID || query.get("code_challenge_method") !== "S256")
      throw new Error("Refused");
    const code = `4/${crypto.randomBytes(8).toString("hex")}`;
    this.codes.set(code, query.get("code_challenge")!);
    const back = new URLSearchParams({ state: query.get("state")!, code, scope: this.scope });
    return `${query.get("redirect_uri")}/?${back.toString()}`;
  }
  /** Takes back the tokens given, as after an hour. */
  expire(): void {
    this.tokens = new Set();
  }

  private async answer(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const parts: Buffer[] = [];
    for await (const part of req) parts.push(part as Buffer);
    const body = Buffer.concat(parts);
    const url = new URL(req.url!, this.address);
    const json = (value: unknown, status = 200, headers: http.OutgoingHttpHeaders = {}) =>
      void res.writeHead(status, { "Content-Type": "application/json", ...headers }).end(JSON.stringify(value));
    const fail = (status: number, reason: string) =>
      json({ error: { code: status, message: reason, errors: [{ reason }] } }, status);

    if (url.pathname === "/token") return this.token(new URLSearchParams(body.toString()), json);
    const asked = { method: req.method!, path: url.pathname, query: url.searchParams, range: req.headers.range };
    this.asked.push(asked);
    const instead = this.before?.(asked);
    if (instead === "drop") return void req.socket.destroy();
    if (instead) return fail(instead.status, instead.reason);

    const session = this.sessions.get(url.searchParams.get("session") ?? "");
    if (session) {
      const range = req.headers["content-range"] ?? "";
      const said = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range);
      if (said) {
        if (Number(said[1]) !== session.data.length || Number(said[3]) !== session.size) return fail(400, "badRange");
        if (Number(said[2]) - Number(said[1]) + 1 !== body.length) return fail(400, "badLength");
        const last = Number(said[2]) + 1 === session.size;
        if (!last && body.length % (256 * 1024)) return fail(400, "badChunk");
        session.data = Buffer.concat([session.data, this.takes === null ? body : body.subarray(0, this.takes)]);
      } else if (range && range !== `bytes */${session.size}`) return fail(400, "badRange");
      if (session.data.length < session.size) {
        const has = session.data.length;
        return void res.writeHead(308, has ? { Range: `bytes=0-${has - 1}` } : {}).end();
      }
      session.file.data = session.data;
      session.file.modified = ++this.clock;
      this.files.set(session.file.id, session.file);
      return json({ id: session.file.id });
    }

    if (!this.tokens.has((req.headers.authorization ?? "").replace("Bearer ", ""))) return fail(401, "authError");
    const id = /\/drive\/v3\/files\/([^/]+)$/.exec(url.pathname)?.[1];
    const file = id ? this.files.get(id) : undefined;
    if (id && !file) return fail(404, "notFound");
    if (url.pathname === "/drive/v3/about") return json({ user: { emailAddress: "me@example.com" } });
    if (url.pathname.startsWith("/upload/")) {
      const given = JSON.parse(body.toString()) as Partial<DriveFile>;
      const next = file ? { ...file } : this.make(given);
      const key = crypto.randomUUID();
      const size = Number(req.headers["x-upload-content-length"]);
      this.sessions.set(key, { file: next, size, data: Buffer.alloc(0) });
      return json({}, 200, { Location: `${this.address}/upload?session=${key}` });
    }
    if (req.method === "POST") {
      const made = this.make(JSON.parse(body.toString()) as Partial<DriveFile>);
      this.files.set(made.id, made);
      return json({ id: made.id });
    }
    if (req.method === "DELETE") {
      this.files.delete(id!);
      return void res.writeHead(204).end();
    }
    if (!file) return this.list(url.searchParams, json);
    if (url.searchParams.get("alt") !== "media") return json({ trashed: file.trashed });
    const wanted = /^bytes=(\d+)-(\d*)$/.exec(asked.range ?? "");
    const data = wanted
      ? file.data.subarray(Number(wanted[1]), wanted[2] ? Number(wanted[2]) + 1 : undefined)
      : file.data;
    res.writeHead(wanted ? 206 : 200, { "Content-Length": data.length }).end(data);
  }

  private make({ name = "", mimeType = "", parents = [], appProperties = {} }: Partial<DriveFile>): DriveFile {
    const id = crypto.randomBytes(12).toString("hex");
    return {
      id,
      name,
      mimeType,
      parents,
      appProperties,
      trashed: false,
      modified: ++this.clock,
      data: Buffer.alloc(0),
    };
  }

  private token(form: URLSearchParams, json: (value: unknown, status?: number) => void): void {
    if (form.get("client_id") !== CLIENT_ID || form.get("client_secret") !== CLIENT_SECRET) {
      return json({ error: "invalid_client" }, 401);
    }
    const access = crypto.randomUUID();
    if (form.get("grant_type") === "refresh_token") {
      if (this.signedOut || !form.get("refresh_token")?.startsWith("1//")) return json({ error: "invalid_grant" }, 400);
      this.tokens.add(access);
      return json({ access_token: access, expires_in: 3599, scope: this.scope });
    }
    const code = form.get("code") ?? "";
    const challenge = crypto
      .createHash("sha256")
      .update(form.get("code_verifier") ?? "")
      .digest("base64url");
    if (this.codes.get(code) !== challenge || form.get("redirect_uri") !== "http://localhost") {
      return json({ error: "invalid_grant" }, 400);
    }
    this.codes.delete(code);
    this.tokens.add(access);
    json({ access_token: access, refresh_token: `1//${access}`, expires_in: 3599, scope: this.scope });
  }

  private list(query: URLSearchParams, json: (value: unknown) => void): void {
    const tests = query.get("q")!.split(" and ").join("\n").replace("key='part'\nvalue", "key='part' and value");
    const found = [...this.files.values()].filter((file) =>
      tests.split("\n").every((test) => {
        const [, parent] = /^'(.+)' in parents$/.exec(test) ?? [];
        if (parent) return file.parents.includes(parent);
        const [, name] = /^name = '(.+)'$/.exec(test) ?? [];
        if (name) return file.name === name;
        const [, type] = /^mimeType = '(.+)'$/.exec(test) ?? [];
        if (type) return file.mimeType === type;
        const [, part] = /^appProperties has \{ key='part' and value='(.+)' \}$/.exec(test) ?? [];
        if (part) return file.appProperties.part === part;
        if (test === "trashed = false") return !file.trashed;
        throw new Error(`Not a query: ${test}`);
      }),
    );
    const shown = found.filter(({ name }) => !this.unlisted.has(name)).toSorted((a, b) => b.modified - a.modified);
    // Two at a time, so a listing always goes on.
    const from = Number(query.get("pageToken") ?? 0);
    const files = shown.slice(from, from + 2).map(({ id, name, data }) => ({ id, name, size: String(data.length) }));
    json({ files, ...(from + 2 < shown.length ? { nextPageToken: String(from + 2) } : {}) });
  }
}
