import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";

// browserFetch is mocked for every test (setup.ts); this one sends a form through the real one, to a server here.
const { browserFetch } = await vi.importActual<typeof import("../src/utils/browserFetch")>("../src/utils/browserFetch");

type Received = { headers: http.IncomingHttpHeaders; body: Buffer };
let server: http.Server | null = null;

/** A server that keeps what it's sent; `onData` hears each piece as it comes. */
async function listen(onData: (bytes: number) => void = () => undefined) {
  const received: Received[] = [];
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
      onData(chunks.reduce((sum, c) => sum + c.length, 0));
    });
    req.on("end", () => {
      received.push({ headers: req.headers, body: Buffer.concat(chunks) });
      res.end("ok");
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/upload`, received };
}

afterEach(async () => {
  await new Promise((resolve) => (server ? server.close(resolve) : resolve(null)));
  server = null;
});

describe("a form sent with browserFetch", () => {
  it("goes as multipart framed by its length, its fields and file as they were", async () => {
    const { url, received } = await listen();
    const form = new FormData();
    form.set("key", "uploads/1");
    form.set("policy", 'a "quoted"\nline');
    form.append("file", new Blob([new Uint8Array([1, 2, 3, 250])]), 'my "coin".3mf');
    const res = await browserFetch(url, { method: "POST", body: form, redirect: "manual" });
    expect(await res.text()).toBe("ok");

    const [{ headers, body }] = received;
    expect(headers["transfer-encoding"]).toBeUndefined();
    expect(Number(headers["content-length"])).toBe(body.length);
    expect(headers["content-type"]).toMatch(/^multipart\/form-data; boundary=----WebKitFormBoundary\w{16}$/);
    const parsed = await new Response(body, { headers: { "content-type": headers["content-type"]! } }).formData();
    expect(parsed.get("key")).toBe("uploads/1");
    expect(parsed.get("policy")).toBe('a "quoted"\r\nline');
    const file = parsed.get("file") as File;
    expect(file.name).toBe('my "coin".3mf');
    expect([...new Uint8Array(await file.arrayBuffer())]).toEqual([1, 2, 3, 250]);
  });

  it("sends a file as it reads it, not after reading it whole", async () => {
    let started = false;
    let release = () => undefined as void;
    const { url, received } = await listen(() => {
      started = true;
      release();
    });
    const half = new Uint8Array(64 * 1024).fill(7);
    // Its second half comes only once the server has heard from the request, or after a while if it never does.
    class HeldFile extends File {
      override stream() {
        return new ReadableStream<Uint8Array>({
          async start(controller) {
            controller.enqueue(half);
            await new Promise<void>((resolve) => {
              release = resolve;
              setTimeout(resolve, 3000);
            });
            controller.enqueue(half);
            controller.close();
          },
        }) as ReturnType<File["stream"]>;
      }
    }
    const form = new FormData();
    form.append("file", new HeldFile([half, half], "big.3mf"));
    const before = Date.now();
    await browserFetch(url, { method: "POST", body: form, redirect: "manual" });

    expect(started).toBe(true);
    expect(Date.now() - before).toBeLessThan(2500);
    const parsed = await new Response(received[0].body, {
      headers: { "content-type": received[0].headers["content-type"]! },
    }).formData();
    expect((parsed.get("file") as File).size).toBe(2 * half.length);
  });
});
