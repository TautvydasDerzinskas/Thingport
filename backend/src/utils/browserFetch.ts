import { randomBytes } from "node:crypto";
import { Impit } from "impit";
import { manifestOf, PROVIDER_IDS } from "../providers/index.generated";
import { withIdleLimit } from "./readCapped";

// Some providers' Cloudflare challenges clients by their TLS handshake, whatever the headers or cookies, and Node's
// fetch is on its list. impit sends Chrome's handshake and headers, or Firefox's where a manifest says Chrome's is
// turned away. Firefox 128's exactly: Thingiverse's CDN refuses impit's later Firefox versions as well.
const CLIENTS = {
  chrome: {
    follow: new Impit({ browser: "chrome", timeout: null }),
    manual: new Impit({ browser: "chrome", timeout: null, followRedirects: false }),
  },
  firefox128: {
    follow: new Impit({ browser: "firefox128", timeout: null }),
    manual: new Impit({ browser: "firefox128", timeout: null, followRedirects: false }),
  },
};

function originsOf(key: "browserFetchOrigins" | "browserFetchFirefoxOrigins"): Set<string> {
  return new Set<string>(
    PROVIDER_IDS.flatMap((id) => {
      const manifest = manifestOf(id);
      return (key in manifest ? (manifest as Partial<Record<typeof key, readonly string[]>>)[key] : undefined) ?? [];
    }),
  );
}

const BROWSER_FETCH_ORIGINS = originsOf("browserFetchOrigins");
const FIREFOX_ORIGINS = originsOf("browserFetchFirefoxOrigins");

const NULL_BODY_STATUSES = new Set([204, 205, 304]);

const encoder = new TextEncoder();
const escapeName = (name: string) => name.replace(/\n/g, "%0A").replace(/\r/g, "%0D").replace(/"/g, "%22");
const crlf = (text: string) => text.replace(/\r?\n|\r/g, "\r\n");

/** A form as the multipart body impit writes for one (as undici and Chrome do), but read as it's sent, with its length
 *  counted ahead so it goes out framed the same: impit's own holds the whole body, files and all, twice over. */
function streamedForm(form: FormData): { body: ReadableStream<Uint8Array>; headers: Record<string, string> } {
  const boundary = `----WebKitFormBoundary${randomBytes(12).toString("base64url").replace(/[-_]/g, "x").slice(0, 16)}`;
  const parts: (Uint8Array | Blob)[] = [];
  for (const [name, value] of form) {
    const head = `--${boundary}\r\nContent-Disposition: form-data; name="${escapeName(crlf(name))}"`;
    if (typeof value === "string") {
      parts.push(encoder.encode(`${head}\r\n\r\n${crlf(value)}\r\n`));
      continue;
    }
    const file = value.name ? `; filename="${escapeName(value.name)}"` : "";
    const type = value.type || "application/octet-stream";
    parts.push(encoder.encode(`${head}${file}\r\nContent-Type: ${type}\r\n\r\n`), value, encoder.encode("\r\n"));
  }
  parts.push(encoder.encode(`--${boundary}--\r\n`));
  const length = parts.reduce((sum, part) => sum + (part instanceof Blob ? part.size : part.byteLength), 0);
  async function* chunks() {
    for (const part of parts) {
      if (part instanceof Blob) yield* part.stream();
      else yield part;
    }
  }
  return {
    body: ReadableStream.from(chunks()),
    headers: { "content-type": `multipart/form-data; boundary=${boundary}`, "content-length": String(length) },
  };
}

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/** Exact provider origins that challenge Node's own fetch. */
export function needsBrowserFetch(url: string): boolean {
  const origin = originOf(url);
  return origin !== null && (BROWSER_FETCH_ORIGINS.has(origin) || FIREFOX_ORIGINS.has(origin));
}

/** Whose handshake a request to `url` is sent with. A redirect followed keeps the first one's. */
export function browserFetchAs(url: string): keyof typeof CLIENTS {
  const origin = originOf(url);
  return origin !== null && FIREFOX_ORIGINS.has(origin) ? "firefox128" : "chrome";
}

/** fetch with Chrome's TLS fingerprint. `timeoutMs` covers waiting for the response, not reading
 * the body, which only fails on silence (readCapped.ts). The caller's User-Agent is dropped: one that doesn't match the handshake is itself a
 * bot signal. A form's body carries files (Thingiverse's uploads), each read from its Blob as it's sent. */
export async function browserFetch(
  url: string,
  {
    method = "GET",
    body,
    headers = {},
    timeoutMs,
    signal,
    redirect = "follow",
  }: {
    method?: "GET" | "POST" | "PATCH";
    body?: string | FormData;
    headers?: Record<string, string>;
    timeoutMs?: number;
    signal?: AbortSignal;
    redirect?: "follow" | "manual";
  },
): Promise<Response> {
  const sent = Object.fromEntries(Object.entries(headers).filter(([name]) => name.toLowerCase() !== "user-agent"));
  const form = body instanceof FormData ? streamedForm(body) : null;
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort);
  const timeout = timeoutMs ? setTimeout(onAbort, timeoutMs) : undefined;
  try {
    const client = CLIENTS[browserFetchAs(url)][redirect === "follow" ? "follow" : "manual"];
    const res = await client.fetch(url, {
      method,
      body: form?.body ?? body,
      headers: { ...sent, ...form?.headers },
      signal: controller.signal,
    });
    // A standard Response, so callers and helpers typed for fetch's take it as is.
    // Unlike Node's fetch, this has no limit of its own on a body that goes silent.
    const resBody = NULL_BODY_STATUSES.has(res.status) ? null : res.body && withIdleLimit(res.body);
    const out = new Response(resBody, { status: res.status, statusText: res.statusText, headers: res.headers });
    Object.defineProperty(out, "url", { value: res.url || url });
    return out;
  } finally {
    // The caller's signal stays wired: like fetch's, it also cuts off reading the body.
    clearTimeout(timeout);
  }
}
