import { describe, expect, it } from "vitest";
import { LOCALES } from "../constants/languages";
import { type AuthSlot, MANIFESTS, PROVIDER_IDS, type ProviderId, manifestOf } from "./index.generated";
import { ACCOUNT_DIALOGS } from "./accountDialogs";
import { tileSlot } from "./overrides";

const camelCase = (name: string) => name.replace(/_(\w)/g, (_, c: string) => c.toUpperCase());

/** The strings the UI looks up for a provider, by what its manifest says it has. */
function requiredKeys(id: ProviderId): string[] {
  const manifest = MANIFESTS[id];
  const auth = manifest.auth as readonly AuthSlot[];
  // The sign-in its tile connects: "default", or one named otherwise (Printables'), whose form keeps its own words.
  const own = auth.find((a) => a.slot === tileSlot(id));
  const keys = ["about.summary", "about.signIn", "about.grab", "about.setup", "admin.description", "sync.notConnected"];
  if (!own) keys.push("status.alwaysConnected");
  else {
    const form = own.slot === "default" ? "connect" : `connect.${own.slot}`;
    keys.push(`${form}.steps`, `${form}.placeholder`, "status.disabledReason");
    if (own.slot !== "default") keys.push(`${form}.title`, `${form}.save`, "status.notConnected");
    if (own.fields.length > 1) keys.push(...own.fields.map((f) => `connect.${camelCase(f.name)}Label`));
    if (own.scope === "instance") keys.push("connect.shared", "status.adminOnly");
    else keys.push("status.expired", "status.expiredStatus");
  }
  const regions = new Set<string>(manifestOf(id).regions?.map((region) => region.id));
  for (const extra of auth.filter((a) => a.slot !== "default" && a !== own)) {
    if (extra.scope === "instance") keys.push("admin.key.heading", "admin.keyStatus.set", "admin.keyStatus.missing");
    // Another site's sign-in, the tile's own on its connect form's toggle: its steps, and its words for running out.
    else if (regions.has(extra.slot)) {
      keys.push(`connect.${extra.slot}.steps`, `connect.${extra.slot}.placeholder`);
      keys.push(`status.${extra.slot}.expired`, `status.${extra.slot}.expiredStatus`);
    }
    // The user's own account, connected in a dialog of its own: its menu entry, and how the tile reads with it alone.
    else if (ACCOUNT_DIALOGS[id]?.slot === extra.slot) {
      keys.push("account.menu", "account.title", "status.ownAccount", "status.notConnected");
    } else keys.push(...["title", "paste", "save", "placeholder", "steps"].map((k) => `connect.${extra.slot}.${k}`));
  }
  if (own?.scope === "instance") keys.push("admin.key.heading", "admin.keyStatus.set", "admin.keyStatus.missing");
  if (manifest.capabilities.ownLists === "username") {
    keys.push("sync.usernameHint", "sync.usernamePlaceholder", "sync.showing", "sync.forgetMessage");
  }
  return keys;
}

const lookup = (node: unknown, path: string) =>
  path.split(".").reduce<unknown>((at, key) => (at && typeof at === "object" ? (at as never)[key] : undefined), node);

describe("provider strings", () => {
  it.each(Object.keys(LOCALES))("%s has every string each provider's manifest calls for", (code) => {
    const providers = LOCALES[code].providers;
    const missing = PROVIDER_IDS.flatMap((id) =>
      requiredKeys(id)
        .filter((key) => lookup(providers?.[id], key) === undefined)
        .map((key) => `providers:${id}.${key}`),
    );
    expect(missing).toEqual([]);
  });
});
