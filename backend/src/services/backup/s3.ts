import crypto from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { AwsClient } from "aws4fetch";
import { load } from "cheerio";
import { BackupError, type PlaceErrorCode } from "./errors";
import { type Answer, send, textOf } from "./http";
import { type Place, type PlaceEntry, PlaceFileMissing } from "./place";

// A folder of a bucket, on Amazon S3 or anything that speaks its API: Cloudflare R2, Backblaze B2, MinIO, Garage.
// Buckets are named in the path, which all of them take, and http:// is fine for one on the home network.

export type S3Config = {
  /** Its address without the bucket: https://s3.eu-central-1.amazonaws.com, http://192.168.1.20:9000. */
  endpoint: string;
  region: string;
  bucket: string;
  /** The folder in the bucket, "" for all of it. */
  folder: string;
  accessKey: string;
  secretKey: string;
};

/** A file up to this goes in one request, and a bigger one in parts of it: what's sent again when one fails. */
const PART_BYTES = 16 * 1024 * 1024;
/** S3 takes 10,000 parts; a little under, for a file bigger than those would hold. */
const MAX_PARTS = 9000;
const REQUEST_MS = 30 * 60_000;

export const s3Limits = { tries: 5, waitMs: 1000 };

const CODES: Record<string, PlaceErrorCode> = {
  NoSuchBucket: "place_no_bucket",
  InvalidBucketName: "place_no_bucket",
  AccessDenied: "place_denied",
  AllAccessDisabled: "place_denied",
  InvalidAccessKeyId: "place_denied",
  SignatureDoesNotMatch: "place_denied",
  Unauthorized: "place_denied",
  PermanentRedirect: "place_region",
  AuthorizationHeaderMalformed: "place_region",
  IllegalLocationConstraintException: "place_region",
  RequestTimeTooSkewed: "place_clock",
  QuotaExceeded: "place_full",
  XMinioStorageFull: "place_full",
  XMinioAdminBucketQuotaExceeded: "place_full",
};

/** The service's own reason, from its answer. */
function refusal(status: number, text: string): BackupError {
  const xml = load(text, { xml: true });
  const code = xml("Error > Code").first().text();
  const said = xml("Error > Message").first().text();
  const known =
    CODES[code] ??
    (status === 401 || status === 403
      ? "place_denied"
      : status >= 300 && status < 400
        ? "place_region"
        : status === 507
          ? "place_full"
          : "place_failed");
  return new BackupError(known, [`HTTP ${status}`, code, said].filter(Boolean).join(": ").slice(0, 500));
}

function unreachable(err: unknown): BackupError {
  const { cause, message } = err as Error & { cause?: { code?: string; message?: string } };
  return new BackupError("place_unreachable", cause?.message || cause?.code || message);
}

type Asked = {
  method?: string;
  query?: Record<string, string>;
  body?: Buffer;
  headers?: Record<string, string>;
};

export class S3Place implements Place {
  private readonly client: AwsClient;
  private readonly base: string;
  private readonly folder: string;

  constructor(
    config: S3Config,
    private readonly tries = s3Limits.tries,
  ) {
    this.client = new AwsClient({
      accessKeyId: config.accessKey,
      secretAccessKey: config.secretKey,
      service: "s3",
      region: config.region,
    });
    this.base = `${config.endpoint.replace(/\/+$/, "")}/${config.bucket}`;
    this.folder = config.folder ? `${config.folder}/` : "";
  }

  /** One request, tried again when the connection or the service fails. Its answer is 2xx, or 404 for a file. */
  private async ask(name: string | null, signal: AbortSignal, asked: Asked = {}): Promise<Answer> {
    const url = new URL(name === null ? this.base : `${this.base}/${this.folder}${name}`);
    for (const [key, value] of Object.entries(asked.query ?? {})) url.searchParams.set(key, value);
    const sha256 = crypto
      .createHash("sha256")
      .update(asked.body ?? "")
      .digest("hex");
    for (let attempt = 1; ; attempt++) {
      let failure: BackupError;
      try {
        const method = asked.method ?? "GET";
        const signed = await this.client.sign(url, {
          method,
          // Signed with the body's own hash, so the service refuses one that was changed or cut on its way.
          headers: { ...asked.headers, "X-Amz-Content-Sha256": sha256 },
          body: asked.body as RequestInit["body"],
        });
        const res = await send(
          new URL(signed.url),
          { method, headers: Object.fromEntries(signed.headers), body: asked.body },
          AbortSignal.any([signal, AbortSignal.timeout(REQUEST_MS)]),
        );
        if (res.status >= 200 && res.status < 300) return res;
        const text = await textOf(res);
        if (res.status === 404 && name !== null && !text.includes("NoSuchBucket")) throw new PlaceFileMissing(name);
        failure = refusal(res.status, text);
        if (res.status < 500 && res.status !== 429 && res.status !== 408) throw failure;
        if (failure.code === "place_full") throw failure;
      } catch (err) {
        signal.throwIfAborted();
        if (err instanceof BackupError || err instanceof PlaceFileMissing) throw err;
        failure = unreachable(err);
      }
      if (attempt >= this.tries) throw failure;
      await wait(s3Limits.waitMs * 2 ** (attempt - 1), undefined, { signal });
    }
  }

  private async write(name: string, signal: AbortSignal, asked: Asked): Promise<Answer> {
    try {
      return await this.ask(name, signal, asked);
    } catch (err) {
      if (err instanceof PlaceFileMissing) throw new BackupError("place_failed", `${name} couldn't be written.`);
      throw err;
    }
  }

  async put(name: string, size: number, body: AsyncIterable<Buffer>, signal: AbortSignal): Promise<void> {
    const partBytes = Math.max(PART_BYTES, Math.ceil(size / MAX_PARTS));
    let upload: string | null = null;
    const tags: string[] = [];
    let held: Buffer[] = [];
    let length = 0;
    const sendPart = async () => {
      const part = Buffer.concat(held);
      held = [];
      length = 0;
      const query = { partNumber: String(tags.length + 1), uploadId: upload! };
      const res = await this.write(name, signal, { method: "PUT", query, body: part });
      await textOf(res);
      const tag = res.headers.etag;
      if (!tag) throw new BackupError("place_failed", "The service didn't say what it stored.");
      tags.push(tag);
    };
    try {
      for await (const chunk of body) {
        for (let rest = chunk; rest.length;) {
          // More is coming than one request takes.
          if (length === partBytes) {
            upload ??= await this.begin(name, signal);
            await sendPart();
          }
          const taken = rest.subarray(0, partBytes - length);
          held.push(taken);
          length += taken.length;
          rest = rest.subarray(taken.length);
        }
      }
      if (!upload) {
        const res = await this.write(name, signal, { method: "PUT", body: Buffer.concat(held) });
        await textOf(res);
        return;
      }
      if (length) await sendPart();
      const parts = tags.map(
        (tag, index) => `<Part><PartNumber>${index + 1}</PartNumber><ETag>${escapeXml(tag)}</ETag></Part>`,
      );
      const res = await this.write(name, signal, {
        method: "POST",
        query: { uploadId: upload },
        headers: { "Content-Type": "application/xml" },
        body: Buffer.from(`<CompleteMultipartUpload>${parts.join("")}</CompleteMultipartUpload>`),
      });
      // It may start answering 200 and then fail.
      const text = await textOf(res);
      if (load(text, { xml: true })("Error").length) throw refusal(500, text);
    } catch (err) {
      if (upload) await this.drop(name, upload).catch(() => undefined);
      throw err;
    }
  }

  private async begin(name: string, signal: AbortSignal): Promise<string> {
    const res = await this.write(name, signal, { method: "POST", query: { uploads: "" } });
    const id = load(await textOf(res), { xml: true })("UploadId")
      .first()
      .text();
    if (!id) throw new BackupError("place_failed", "The service didn't start the upload.");
    return id;
  }

  /** On its own signal: it's done after the copy was stopped. */
  private async drop(name: string, uploadId: string): Promise<void> {
    await textOf(await this.ask(name, AbortSignal.timeout(10_000), { method: "DELETE", query: { uploadId } }));
  }

  async *read(name: string, signal: AbortSignal, range?: { start: number; end: number }): AsyncGenerator<Buffer> {
    if (range && range.end <= range.start) return;
    let at = range?.start ?? 0;
    for (let failures = 0; ;) {
      const whole = !range && at === 0;
      const headers: Record<string, string> = whole ? {} : { Range: `bytes=${at}-${range ? range.end - 1 : ""}` };
      const res = await this.ask(name, signal, { headers });
      if (!whole && res.status !== 206) {
        res.body.destroy();
        throw new BackupError("place_failed", "The service can't send part of a file.");
      }
      const length = Number(res.headers["content-length"] ?? Number.NaN);
      let came = 0;
      try {
        for await (const chunk of res.body as AsyncIterable<Buffer>) {
          came += chunk.length;
          at += chunk.length;
          failures = 0;
          yield chunk;
        }
        if (!Number.isNaN(length) && came < length) throw new Error("The connection closed early.");
        return;
      } catch (err) {
        signal.throwIfAborted();
        if (++failures >= this.tries) throw unreachable(err);
        await wait(s3Limits.waitMs * failures, undefined, { signal });
      }
    }
  }

  async *list(prefix: string, signal: AbortSignal): AsyncGenerator<PlaceEntry> {
    let token: string | null = null;
    do {
      const query: Record<string, string> = { "list-type": "2", prefix: `${this.folder}${prefix}` };
      if (token) query["continuation-token"] = token;
      const res = await this.ask(null, signal, { query });
      const text = await textOf(res);
      // Clean-up deletes what a listing doesn't show in use, so half of one is no listing.
      if (!/<\/ListBucketResult>\s*$/.test(text)) throw incomplete();
      const xml = load(text, { xml: true });
      for (const one of xml("Contents").toArray()) {
        const key = xml(one).children("Key").text();
        if (key.startsWith(this.folder)) {
          yield { name: key.slice(this.folder.length), size: Number(xml(one).children("Size").text()) };
        }
      }
      token = xml("IsTruncated").text() === "true" ? xml("NextContinuationToken").text() : null;
      if (token === "") throw incomplete();
    } while (token);
  }

  async remove(name: string, signal: AbortSignal): Promise<void> {
    try {
      await textOf(await this.ask(name, signal, { method: "DELETE" }));
    } catch (err) {
      if (!(err instanceof PlaceFileMissing)) throw err;
    }
  }

  /** The parts of uploads never finished: they're paid for, and no listing of files shows them. */
  async tidy(signal: AbortSignal): Promise<void> {
    const res = await this.ask(null, signal, { query: { uploads: "", prefix: this.folder } });
    const xml = load(await textOf(res), { xml: true });
    for (const one of xml("Upload").toArray()) {
      // drop() isn't on this signal, as it also clears up after an upload cut off.
      signal.throwIfAborted();
      const key = xml(one).children("Key").text();
      if (!key.startsWith(this.folder)) continue;
      await this.drop(key.slice(this.folder.length), xml(one).children("UploadId").text());
    }
  }
}

const incomplete = () => new BackupError("place_failed", "The service's list of files is incomplete.");

const escapeXml = (text: string) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
