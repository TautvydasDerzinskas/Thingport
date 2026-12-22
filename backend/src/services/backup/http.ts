import http from "node:http";
import https from "node:https";
import { setTimeout as wait } from "node:timers/promises";
import { BackupError } from "./errors";

// Requests to the places backups are copied to. Not fetch: Node's own ends the whole process, past any catch, when a
// server that said "Connection: close" does so while a file it sent is still being read (undici's assert(!this.paused)),
// and a restore reads slower than most servers send.

export type Asked = { method?: string; headers?: Record<string, string>; body?: Buffer };

export type Answer = {
  status: number;
  headers: http.IncomingHttpHeaders;
  /** To be read or destroyed: it keeps the connection until then. */
  body: http.IncomingMessage;
};

/** One request; follows no redirect. */
export function send(url: URL, { method = "GET", headers, body }: Asked, signal: AbortSignal): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const request = (url.protocol === "https:" ? https : http).request(url, {
      method,
      headers: { ...headers, ...(body || method !== "GET" ? { "Content-Length": String(body?.length ?? 0) } : {}) },
      signal,
    });
    // Also after the answer came, when it's for whoever reads the body to see.
    request.on("error", reject);
    request.on("response", (answer) => {
      answer.on("error", () => undefined);
      resolve({ status: answer.statusCode ?? 0, headers: answer.headers, body: answer });
    });
    request.end(body);
  });
}

/** An answer's text, which is short. */
export async function textOf(answer: Answer): Promise<string> {
  const parts: Buffer[] = [];
  for await (const part of answer.body as AsyncIterable<Buffer>) parts.push(part);
  return Buffer.concat(parts).toString("utf8");
}

export function unreachable(err: unknown): BackupError {
  const { code, message } = err as NodeJS.ErrnoException;
  return new BackupError("place_unreachable", message || code || "No answer");
}

/** A file's bytes, or those of `range`, going on where a broken connection stopped it. `ask` answers 2xx or throws. */
export async function* readOn(
  ask: (headers: Record<string, string>) => Promise<Answer>,
  range: { start: number; end: number } | undefined,
  signal: AbortSignal,
  { tries, waitMs }: { tries: number; waitMs: number },
): AsyncGenerator<Buffer> {
  if (range && range.end <= range.start) return;
  let at = range?.start ?? 0;
  for (let failures = 0; ;) {
    const whole = !range && at === 0;
    const res = await ask(whole ? {} : { Range: `bytes=${at}-${range ? range.end - 1 : ""}` });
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
      if (++failures >= tries) throw unreachable(err);
      await wait(waitMs * failures, undefined, { signal });
    }
  }
}
