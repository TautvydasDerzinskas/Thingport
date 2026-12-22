import http from "node:http";
import https from "node:https";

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
