import { afterEach, describe, expect, it, vi } from "vitest";
import { uploadBackup } from "./backups";

afterEach(() => {
  vi.unstubAllGlobals();
});

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

/** A server that takes the file, but leaves whatever `hangs` names unanswered until it's aborted. */
function server(hangs: (method: string, path: string) => boolean) {
  const asked: string[] = [];
  const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async (url: string, init: RequestInit) => {
    const at = url.replace(/^.*\/admin\/backups/, "");
    asked.push(`${init.method} ${at}`);
    if (hangs(init.method!, at)) {
      return new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(init.signal!.reason as Error));
      });
    }
    if (init.method === "PUT") return json({ received: 4 });
    return init.method === "DELETE" ? new Response(null, { status: 204 }) : json({ id: "u" });
  });
  vi.stubGlobal("fetch", fetch);
  return asked;
}

describe("sending a backup file", () => {
  it("is cancelled while the server checks it", async () => {
    const asked = server((_method, at) => at.endsWith("/finish"));
    const stop = new AbortController();
    const sent = uploadBackup(new File(["file"], "b.tar"), () => undefined, stop.signal);
    await vi.waitFor(() => expect(asked).toContain("POST /uploads/u/finish"));
    stop.abort();
    await expect(sent).rejects.toMatchObject({ name: "AbortError" });
    expect(asked.at(-1)).toBe("DELETE /uploads/u");
  });

  it("is cancelled before the server has answered, and dropped there once it has", async () => {
    let answer!: (res: Response) => void;
    const asked: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn<(url: string, init: RequestInit) => Promise<Response>>((url, init) => {
        asked.push(`${init.method} ${url.replace(/^.*\/admin\/backups/, "")}`);
        if (init.method === "DELETE") return Promise.resolve(new Response(null, { status: 204 }));
        return new Promise((resolve) => (answer = resolve));
      }),
    );
    const stop = new AbortController();
    const sent = uploadBackup(new File(["file"], "b.tar"), () => undefined, stop.signal);
    stop.abort();
    await expect(sent).rejects.toMatchObject({ name: "AbortError" });
    expect(asked).toEqual(["POST /uploads"]);
    answer(json({ id: "u" }));
    await vi.waitFor(() => expect(asked.at(-1)).toBe("DELETE /uploads/u"));
  });

  it("is cancelled even when the server doesn't answer that", async () => {
    server((method, at) => method === "DELETE" || at.endsWith("/finish"));
    const stop = new AbortController();
    const sent = uploadBackup(new File(["file"], "b.tar"), () => undefined, stop.signal);
    setTimeout(() => stop.abort(), 50);
    await expect(sent).rejects.toMatchObject({ name: "AbortError" });
  }, 4500);

  it("is cancelled at once between tries", async () => {
    const asked: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async (_url: string, init: RequestInit) => {
        asked.push(init.method!);
        if (init.method === "PUT") throw new TypeError("offline");
        return init.method === "DELETE" ? new Response(null, { status: 204 }) : json({ id: "u" });
      }),
    );
    const stop = new AbortController();
    const sent = uploadBackup(new File(["file"], "b.tar"), () => undefined, stop.signal);
    await vi.waitFor(() => expect(asked).toContain("PUT"));
    const at = Date.now();
    stop.abort();
    await expect(sent).rejects.toMatchObject({ name: "AbortError" });
    expect(Date.now() - at).toBeLessThan(500);
    expect(asked).toEqual(["POST", "PUT", "DELETE"]);
  });
});
