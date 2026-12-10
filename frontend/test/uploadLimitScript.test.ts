import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

// The image's start-up script (upload-limit.sh), run on a copy that writes into a scratch folder instead of /etc/nginx.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "upload-limit-"));
const template = path.join(dir, "default.conf.template");
const target = path.join(dir, "default.conf");
const script = path.join(dir, "upload-limit.sh");
fs.copyFileSync(new URL("../nginx.conf", import.meta.url), template);
fs.writeFileSync(
  script,
  fs
    .readFileSync(new URL("../upload-limit.sh", import.meta.url), "utf8")
    .replace("/etc/nginx/thingport/default.conf.template", template)
    .replace("/etc/nginx/conf.d/default.conf", target),
);

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

/** What the script writes for `value`, and what it says. It must never fail: a failure stops the container. */
function startWith(value: string | undefined) {
  fs.rmSync(target, { force: true });
  const env: Record<string, string> = { PATH: process.env.PATH ?? "/usr/bin:/bin" };
  if (value !== undefined) env.UPLOAD_MAX_MB = value;
  const said = execFileSync("sh", [script], { env, encoding: "utf8" });
  const conf = fs.readFileSync(target, "utf8");
  return { said, conf, limit: /client_max_body_size (\d+)m;/.exec(conf)?.[1] };
}

describe("upload-limit.sh", () => {
  it("writes the limit into the cap on /api/ and into the message for an upload over it", () => {
    const { conf, limit } = startWith("2048");
    expect(limit).toBe("2048");
    expect(conf).toContain('"detail":"This upload is larger than 2048 MB');
    expect(conf).not.toContain("${UPLOAD_MAX_MB}");
    // The partner link's replies stay unlimited.
    expect(conf).toContain("client_max_body_size 0;");
  });

  it("uses 512 when the setting is missing or empty", () => {
    expect(startWith(undefined).limit).toBe("512");
    expect(startWith("").limit).toBe("512");
  });

  it("drops spaces around the value and leading zeros", () => {
    expect(startWith(" 0010 ").limit).toBe("10");
  });

  it("ignores anything but a whole number from 1 up, saying so, and uses 512", () => {
    const bad = ["0", "000", "-5", "1.5", "2g", "lots", "1234567890", "512\n1024"];
    const results = bad.map((value) => {
      const { said, limit } = startWith(value);
      return { value, limit, warned: said.includes("isn't a whole number of megabytes, so it's ignored") };
    });
    expect(results).toEqual(bad.map((value) => ({ value, limit: "512", warned: true })));
  });
});
