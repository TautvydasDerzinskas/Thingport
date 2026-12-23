import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

// The image's start-up script (nginx-config.sh), run on a copy of nginx.conf in a scratch folder instead of /etc/nginx.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nginx-config-"));
const template = path.join(dir, "default.conf.template");
const target = path.join(dir, "default.conf");
const script = fileURLToPath(new URL("../nginx-config.sh", import.meta.url));
fs.copyFileSync(new URL("../nginx.conf", import.meta.url), template);

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

/** What the script writes for these settings, and what it says. It must never fail: a failure stops the container. */
function startWith(settings: Record<string, string | undefined>) {
  fs.rmSync(target, { force: true });
  const env: Record<string, string> = { PATH: process.env.PATH ?? "/usr/bin:/bin" };
  for (const [key, value] of Object.entries(settings)) if (value !== undefined) env[key] = value;
  const said = execFileSync("sh", [script, template, target], { env, encoding: "utf8" });
  const conf = fs.readFileSync(target, "utf8");
  return {
    said,
    conf,
    limit: /client_max_body_size (\d+)m;/.exec(conf)?.[1],
    port: /listen (\S+);/.exec(conf)?.[1],
    backends: [...conf.matchAll(/proxy_pass +http:\/\/(\S+);/g)].map((match) => match[1]),
  };
}

const limitOf = (value: string | undefined) => startWith({ UPLOAD_MAX_MB: value });

describe("nginx-config.sh", () => {
  it("fills in every setting and leaves no ${...} behind", () => {
    const { conf, limit, port, backends } = startWith({
      UPLOAD_MAX_MB: "2048",
      NGINX_PORT: "8080",
      BACKEND_ADDRESS: "127.0.0.1:8000",
    });
    expect({ limit, port, backends }).toEqual({
      limit: "2048",
      port: "8080",
      backends: ["127.0.0.1:8000", "127.0.0.1:8000"],
    });
    expect(conf).not.toMatch(/\$\{[A-Z_]+\}/);
  });

  it("uses the two-container defaults when nothing is set", () => {
    const { said, limit, port, backends } = startWith({});
    expect({ limit, port, backends }).toEqual({ limit: "512", port: "80", backends: ["backend:8000", "backend:8000"] });
    expect(said).not.toContain("ignored");
  });

  it("writes the limit into the cap on /api/ and into the message for an upload over it", () => {
    const { conf, limit } = limitOf("2048");
    expect(limit).toBe("2048");
    expect(conf).toContain('"detail":"This upload is larger than 2048 MB');
    // The partner link's replies stay unlimited.
    expect(conf).toContain("client_max_body_size 0;");
  });

  it("keeps sessions and share links' keys out of the log", () => {
    const { conf } = startWith({});
    const rules = [...conf.matchAll(/^ {4}"~(\^.+)"\s+"(\$.+)";$/gm)].map(([, pattern, logged]) => ({
      pattern: new RegExp(pattern),
      logged: logged.replace(/\$(\w+)/g, "$<$1>"),
    }));
    const log = (request: string) => {
      const rule = rules.find(({ pattern }) => pattern.test(request));
      return rule ? request.replace(rule.pattern, rule.logged) : request;
    };
    expect(rules).toHaveLength(3);
    expect(log("GET /s/Zk3-9f_Qw HTTP/1.1")).toBe("GET /s/*** HTTP/1.1");
    expect(log("GET /api/s/Zk3-9f_Qw/plate/1/thumb.jpg?v=2 HTTP/1.1")).toBe(
      "GET /api/s/***/plate/1/thumb.jpg?v=2 HTTP/1.1",
    );
    expect(log("GET /api/t/secret/print/1 HTTP/1.1")).toBe("GET /api/t/***/print/1 HTTP/1.1");
    expect(log("GET /api/social HTTP/1.1")).toBe("GET /api/social HTTP/1.1");
  });

  it("uses 512 when the limit is missing or empty", () => {
    expect(limitOf(undefined).limit).toBe("512");
    expect(limitOf("").limit).toBe("512");
  });

  it("drops spaces around the values and leading zeros", () => {
    expect(limitOf(" 0010 ").limit).toBe("10");
    expect(startWith({ NGINX_PORT: " 08080 " }).port).toBe("8080");
    expect(startWith({ BACKEND_ADDRESS: " api.local:08000 " }).backends[0]).toBe("api.local:8000");
  });

  it("ignores a limit that isn't a whole number from 1 up, saying so, and uses 512", () => {
    const bad = ["0", "000", "-5", "1.5", "2g", "lots", "1234567890", "512\n1024"];
    const results = bad.map((value) => {
      const { said, limit } = limitOf(value);
      return { value, limit, warned: said.includes("isn't a whole number of megabytes, so it's ignored") };
    });
    expect(results).toEqual(bad.map((value) => ({ value, limit: "512", warned: true })));
  });

  it("uses the one-container image's own defaults there, for settings missing, empty or not valid", () => {
    const single = (settings: Record<string, string>) => startWith({ THINGPORT_SETUP: "single", ...settings });
    for (const settings of [
      {},
      { NGINX_PORT: "", BACKEND_ADDRESS: "" },
      { NGINX_PORT: "http", BACKEND_ADDRESS: "x" },
    ]) {
      const { port, backends } = single(settings);
      expect({ settings, port, backends }).toEqual({
        settings,
        port: "8080",
        backends: ["127.0.0.1:8000", "127.0.0.1:8000"],
      });
    }
    expect(single({ NGINX_PORT: "8081", BACKEND_ADDRESS: "api:9000" })).toMatchObject({
      port: "8081",
      backends: ["api:9000", "api:9000"],
    });
  });

  it("ignores a port that isn't one, saying so, and listens on 80", () => {
    const bad = ["0", "65536", "123456", "80a", "-1", "8080\n80", "80; listen 81"];
    const results = bad.map((value) => {
      const { said, port } = startWith({ NGINX_PORT: value });
      return { value, port, warned: said.includes("isn't a port, so it's ignored") };
    });
    expect(results).toEqual(bad.map((value) => ({ value, port: "80", warned: true })));
  });

  it("ignores a backend address that isn't host:port, saying so, and uses backend:8000", () => {
    const bad = ["backend", "backend:", ":8000", "backend:http", "backend:70000", "a:1:2", "back end:8000"];
    const injected = ["backend:8000; deny all", "evil/x:80", "a&b:80", "backend:8000\nlisten 81"];
    const results = [...bad, ...injected].map((value) => {
      const { said, backends } = startWith({ BACKEND_ADDRESS: value });
      return { value, backends, warned: said.includes("isn't host:port, so it's ignored") };
    });
    expect(results).toEqual(
      [...bad, ...injected].map((value) => ({ value, backends: ["backend:8000", "backend:8000"], warned: true })),
    );
  });
});
