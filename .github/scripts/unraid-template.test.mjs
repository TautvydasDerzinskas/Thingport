// Checks the Unraid Community Applications files in docs/install/unraid/community-apps, which are copied unchanged to
// Thingport/unraid-templates. Run with: node --test .github/scripts/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const folder = new URL("../../docs/install/unraid/community-apps/", import.meta.url);
const read = (path) => readFileSync(new URL(path, folder), "utf8");

const CONFIG_ATTRIBUTES = [
  "Name",
  "Target",
  "Default",
  "Mode",
  "Description",
  "Type",
  "Display",
  "Required",
  "Mask",
].sort();

// From https://ca.unraid.net/submit/help/repository-xml
const CATEGORIES = new Set(
  `AI: Backup: Cloud: Crypto: Downloaders: Drivers: GameServers: HomeAutomation:
  MediaApp: MediaApp:Books MediaApp:Music MediaApp:Photos MediaApp:Video MediaApp:Other
  MediaServer: MediaServer:Books MediaServer:Music MediaServer:Photos MediaServer:Video MediaServer:Other
  Network: Network:DNS Network:FTP Network:Management Network:Messenger Network:Proxy Network:Voip Network:VPN
  Network:Privacy Network:Web Network:Other Plugins: Productivity: Security: Tools: Tools:System Tools:Utilities
  Other:`.split(/\s+/),
);
const IMAGE_HOSTS =
  /^(raw\.githubusercontent\.com|github\.com|gitlab\.com|cdn\.jsdelivr\.net|.+\.(github|gitlab)\.io)$/;

function checkText(text) {
  assert.doesNotMatch(text, /</, `bare < in: ${text}`);
  assert.doesNotMatch(text, /&(?!(amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);)/i, `bare & in: ${text}`);
}

// The plain XML these files use: elements, attributes and text, without comments or CDATA. Throws on anything else.
function parse(xml) {
  const root = { name: "", attributes: {}, children: [], text: "" };
  const open = [root];
  const body = xml.replace(/^<\?xml [^?]*\?>/, "");
  const tag = /<(\/?)([A-Za-z][\w.-]*)((?:\s+[\w.-]+="[^"]*")*)\s*(\/?)>/g;
  let end = 0;
  for (const match of body.matchAll(tag)) {
    const text = body.slice(end, match.index);
    checkText(text);
    open.at(-1).text += text;
    end = match.index + match[0].length;
    const [, closing, name, attributeText, empty] = match;
    if (closing) {
      assert.equal(open.length > 1 && open.at(-1).name, name, `</${name}> closes another element`);
      assert.ok(!attributeText && !empty, `malformed </${name}>`);
      open.pop();
      continue;
    }
    const attributes = {};
    for (const [, key, value] of attributeText.matchAll(/([\w.-]+)="([^"]*)"/g)) {
      checkText(value);
      assert.ok(!(key in attributes), `${key} is there twice on <${name}>`);
      attributes[key] = value;
    }
    const element = { name, attributes, children: [], text: "" };
    open.at(-1).children.push(element);
    if (!empty) open.push(element);
  }
  checkText(body.slice(end));
  assert.equal(open.length, 1, `<${open.at(-1).name}> isn't closed`);
  assert.equal((root.text + body.slice(end)).trim(), "", "text outside the root element");
  assert.equal(root.children.length, 1, "one root element");
  return root.children[0];
}

const all = (element, name) => element.children.filter((child) => child.name === name);
function only(element, name) {
  const found = all(element, name);
  assert.equal(found.length, 1, `one <${name}>`);
  return found[0].text.trim();
}

const template = parse(read("templates/thingport.xml"));
const profile = parse(read("ca_profile.xml"));
const configs = all(template, "Config");
const config = (target) => configs.find(({ attributes }) => attributes.Target === target);

test("the XML check refuses malformed files", () => {
  for (const bad of ["<a>b & c</a>", "<a>1 < 2</a>", '<a b="x & y"/>', "<a><b></a></b>", "<a>", "<a/><b/>"]) {
    assert.throws(() => parse(bad), bad);
  }
});

test("the template is a version 2 container and every setting has all its attributes", () => {
  assert.equal(template.name, "Container");
  assert.equal(template.attributes.version, "2");
  for (const { attributes } of configs) {
    assert.deepEqual(Object.keys(attributes).sort(), CONFIG_ATTRIBUTES, attributes.Name);
  }
  assert.equal(new Set(configs.map(({ attributes }) => attributes.Target)).size, configs.length, "a target twice");
});

test("the image is pinned to an exact version, with its major version as the one other choice", () => {
  const [, version, major] =
    only(template, "Repository").match(/^ghcr\.io\/thingport\/thingport:((\d+)\.\d+\.\d+)$/) ?? [];
  assert.ok(version, "an exact x.y.z tag");
  assert.ok(only(template, "DefaultTagDescription"));
  const branches = all(template, "Branch");
  assert.equal(branches.length, 1);
  assert.equal(only(branches[0], "Tag"), major);
  assert.ok(only(branches[0], "TagDescription").includes(`${major}.x`));
  // A branch's own settings would replace the template's whole list.
  assert.equal(all(branches[0], "Config").length, 0);
  assert.ok(read("README.md").includes(`\`${version}\` (default)`), "the README names the same version");
});

test("the port, folders and ids are the ones the image and Unraid use", () => {
  const expected = [
    ["8080", "Port", "tcp", "8580"],
    ["/app/data", "Path", "rw", "/mnt/user/appdata/thingport/data"],
    ["/app/storage", "Path", "rw", "/mnt/user/appdata/thingport/storage"],
    ["PUID", "Variable", "", "99"],
    ["PGID", "Variable", "", "100"],
  ];
  for (const [target, type, mode, value] of expected) {
    const found = config(target);
    assert.ok(found, target);
    const { Type, Mode, Default, Display } = found.attributes;
    assert.deepEqual([Type, Mode, Default, found.text, Display], [type, mode, value, value, "always"], target);
  }
  assert.equal(only(template, "WebUI"), "http://[IP]:[PORT:8080]/");
  assert.equal(only(template, "Network"), "bridge");
  assert.equal(only(template, "Privileged"), "false");
});

test("the database and secret are left to the image, and the other settings are optional", () => {
  assert.equal(config("DATABASE_URL"), undefined);
  assert.equal(config("AUTH_SECRET"), undefined);
  const optional = "PUBLIC_URL SMTP_HOST SMTP_PORT SMTP_SECURE SMTP_USER SMTP_PASS SMTP_FROM".split(" ");
  for (const target of optional) {
    const found = config(target);
    assert.ok(found, target);
    assert.equal(found.attributes.Required, "false", target);
    assert.equal(found.attributes.Display, "advanced", target);
    assert.equal(found.attributes.Mask, String(target === "SMTP_PASS"), target);
  }
  assert.equal(config("SMTP_PASS").attributes.Default + config("SMTP_PASS").text, "", "no password is published");
});

test("Community Applications accepts the categories, images, profile and licence", () => {
  for (const category of only(template, "Category").split(/\s+/)) assert.ok(CATEGORIES.has(category), category);
  for (const file of [template, profile]) {
    const url = new URL(only(file, "Icon"));
    assert.equal(url.protocol, "https:");
    assert.match(url.hostname, IMAGE_HOSTS);
  }
  assert.ok(only(template, "Support"));
  assert.ok(only(template, "Overview"));
  assert.equal(profile.name, "CommunityApplications");
  assert.ok(only(profile, "Profile"));
  assert.match(read("LICENSE"), /^MIT License\n/);
});
