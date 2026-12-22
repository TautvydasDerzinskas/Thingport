import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";

// A bucket for tests, in memory: the part of S3's API backups use (services/backup/s3.ts). It checks each request's
// signature by itself, from the published steps, and that the body is the one signed.

export const ACCESS_KEY = "test-access";
export const SECRET_KEY = "test-secret/with+signs";
export const BUCKET = "my-backups";
const REGION = "eu-test-1";

const sha256 = (data: Buffer | string) => crypto.createHash("sha256").update(data).digest("hex");
const hmac = (key: Buffer | string, text: string) => crypto.createHmac("sha256", key).update(text).digest();
const encoded = (text: string) =>
  encodeURIComponent(text).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

function signatureOf(req: http.IncomingMessage, url: URL): string | null {
  const said = /Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request, ?SignedHeaders=([^,]+), ?Signature=(\w+)/.exec(
    req.headers.authorization ?? "",
  );
  if (!said) return "AccessDenied";
  const [, accessKey, day, region, signed, signature] = said;
  if (accessKey !== ACCESS_KEY) return "InvalidAccessKeyId";
  if (region !== REGION) return "AuthorizationHeaderMalformed";
  const headers = signed.split(";").map((name) => `${name}:${String(req.headers[name]).trim()}\n`);
  const query = [...url.searchParams]
    .map(([key, value]) => `${encoded(key)}=${encoded(value)}`)
    .toSorted()
    .join("&");
  const path = url.pathname.split("/").map((part) => encoded(decodeURIComponent(part)));
  const asked = [req.method, path.join("/"), query, headers.join(""), signed, req.headers["x-amz-content-sha256"]];
  const scope = `${day}/${region}/s3/aws4_request`;
  const text = ["AWS4-HMAC-SHA256", req.headers["x-amz-date"], scope, sha256(asked.join("\n"))].join("\n");
  const key = [day, region, "s3", "aws4_request"].reduce<Buffer | string>(
    (k, part) => hmac(k, part),
    `AWS4${SECRET_KEY}`,
  );
  return hmac(key, text).toString("hex") === signature ? null : "SignatureDoesNotMatch";
}

export type Asked = { method: string; name: string; query: URLSearchParams; range: string | undefined };

export class FakeS3 {
  readonly files = new Map<string, Buffer>();
  readonly uploads = new Map<string, { name: string; parts: Map<number, Buffer> }>();
  readonly asked: Asked[] = [];
  /** What's answered instead: a status and code, a text as if all went well, or "cut" for a connection broken half-way through the body. */
  before:
    | ((asked: Asked) => { status: number; code: string } | { text: string } | "cut" | "hang" | void | Promise<void>)
    | null = null;
  region = REGION;
  /** Whether it closes the connection after each answer. */
  closing = false;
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
    this.files.clear();
    this.uploads.clear();
    this.asked.length = 0;
    this.before = null;
    this.closing = false;
  }
  names(prefix = ""): string[] {
    return [...this.files.keys()].filter((name) => name.startsWith(prefix)).toSorted();
  }

  private async answer(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (this.closing) res.setHeader("Connection", "close");
    const parts: Buffer[] = [];
    for await (const part of req) parts.push(part as Buffer);
    const body = Buffer.concat(parts);
    const url = new URL(req.url!, this.address);
    const [bucket, ...rest] = decodeURIComponent(url.pathname).slice(1).split("/");
    const name = rest.join("/");
    const query = url.searchParams;
    const range = req.headers.range;
    const asked = { method: req.method!, name, query, range };
    this.asked.push(asked);
    const fail = (status: number, code: string) =>
      res.writeHead(status, { "Content-Type": "application/xml" }).end(`<Error><Code>${code}</Code></Error>`);
    const xml = (text: string) => res.writeHead(200, { "Content-Type": "application/xml" }).end(text);

    const refused = signatureOf(req, url);
    if (refused) return void fail(403, refused);
    if (sha256(body) !== req.headers["x-amz-content-sha256"]) return void fail(400, "XAmzContentSHA256Mismatch");
    if (bucket !== BUCKET) return void fail(404, "NoSuchBucket");
    const instead = await this.before?.(asked);
    if (instead === "hang") return;
    if (instead && instead !== "cut" && "text" in instead) return void xml(instead.text);
    if (instead && instead !== "cut") return void fail(instead.status, instead.code);

    if (req.method === "GET" && query.has("list-type")) {
      const found = this.names(query.get("prefix") ?? "");
      // Two at a time, so a listing always goes on.
      const from = Number(query.get("continuation-token") ?? 0);
      const some = found.slice(from, from + 2);
      const more = from + 2 < found.length;
      return void xml(
        `<ListBucketResult><IsTruncated>${more}</IsTruncated>${some
          .map((key) => `<Contents><Key>${key}</Key><Size>${this.files.get(key)!.length}</Size></Contents>`)
          .join("")}${more ? `<NextContinuationToken>${from + 2}</NextContinuationToken>` : ""}</ListBucketResult>`,
      );
    }
    if (req.method === "GET" && query.has("uploads")) {
      const open = [...this.uploads].map(
        ([id, { name: key }]) => `<Upload><Key>${key}</Key><UploadId>${id}</UploadId></Upload>`,
      );
      return void xml(`<ListMultipartUploadsResult>${open.join("")}</ListMultipartUploadsResult>`);
    }
    if (req.method === "POST" && query.has("uploads")) {
      const id = crypto.randomUUID();
      this.uploads.set(id, { name, parts: new Map() });
      return void xml(`<InitiateMultipartUploadResult><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`);
    }
    const upload = query.has("uploadId") ? this.uploads.get(query.get("uploadId")!) : undefined;
    if (query.has("uploadId") && !upload) return void fail(404, "NoSuchUpload");
    if (req.method === "PUT") {
      if (upload) upload.parts.set(Number(query.get("partNumber")), body);
      else this.files.set(name, body);
      return void res.writeHead(200, { ETag: `"${sha256(body).slice(0, 32)}"` }).end();
    }
    if (req.method === "POST" && upload) {
      const listed = [...body.toString().matchAll(/<PartNumber>(\d+)<\/PartNumber><ETag>([^<]+)<\/ETag>/g)];
      const whole = listed.map(([, number]) => upload.parts.get(Number(number))!);
      if (whole.slice(0, -1).some((part) => part.length < 5 * 1024 * 1024)) return void fail(400, "EntityTooSmall");
      this.files.set(upload.name, Buffer.concat(whole));
      this.uploads.delete(query.get("uploadId")!);
      return void xml("<CompleteMultipartUploadResult/>");
    }
    if (req.method === "DELETE") {
      if (upload) this.uploads.delete(query.get("uploadId")!);
      else this.files.delete(name);
      return void res.writeHead(204).end();
    }
    const file = this.files.get(name);
    if (!file) return void fail(404, "NoSuchKey");
    const wanted = /^bytes=(\d+)-(\d*)$/.exec(range ?? "");
    const data = wanted ? file.subarray(Number(wanted[1]), wanted[2] ? Number(wanted[2]) + 1 : undefined) : file;
    res.writeHead(wanted ? 206 : 200, { "Content-Length": data.length });
    if (instead === "cut") {
      res.write(data.subarray(0, Math.ceil(data.length / 2)), () => setTimeout(() => res.destroy(), 20));
      return;
    }
    res.end(data);
  }
}

export const fakeS3Fields = (s3: FakeS3, folder = "thingport") => ({
  kind: "s3",
  service: "other",
  address: s3.address,
  region: s3.region,
  bucket: BUCKET,
  folder,
  access_key: ACCESS_KEY,
  secret_key: SECRET_KEY,
});
