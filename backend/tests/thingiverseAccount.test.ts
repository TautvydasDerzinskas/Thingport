import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";

vi.mock("../src/providers/thingiverse/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/providers/thingiverse/api")>()),
  fetchThingiverseMe: vi.fn<typeof import("../src/providers/thingiverse/api").fetchThingiverseMe>(),
}));

import { createApp } from "../src/app";
import { prisma } from "../src/db";
import { fetchThingiverseMe, ThingiverseAuthError } from "../src/providers/thingiverse/api";
import { readConnection, writeConnection } from "../src/providers/connections";
import { rejectThingiverseUserToken } from "../src/providers/thingiverse/account";
import { thingiverseBrowse } from "../src/providers/thingiverse/browse";
import { thingiverseDetails, thingiverseImport } from "../src/providers/thingiverse/index";
import { readThingiverseLicense } from "../src/providers/thingiverse/licenseReader";
import { thingiverseSync } from "../src/providers/thingiverse/sync";
import { setThingiverseAccessToken, thingiverseReadToken } from "../src/providers/thingiverse/token";
import { thingiverseSignInFrom } from "../src/providers/thingiverse/urls.generated";

const app = createApp();
const me = vi.mocked(fetchThingiverseMe);
const TOKEN = "0123456789abcdef0123456789abcdef";
const NEWER = "fedcba9876543210fedcba9876543210";
const PATH = "/api/providers/thingiverse/connection/publish";

async function register(name: string) {
  const email = `thingiverse-account-${name}-${Date.now()}@example.com`;
  const res = await request(app).post("/api/register").send({ displayName: name, email, password: "password123" });
  if (res.status !== 200) throw new Error(`Failed to register: ${res.status} ${JSON.stringify(res.body)}`);
  // The first user of an empty database is its admin.
  await prisma.user.update({ where: { id: res.body.user.id }, data: { role: "MEMBER" } });
  return { headers: { Authorization: `Bearer ${res.body.token}` }, id: res.body.user.id as string };
}

/** Starts a sign-in and gives back the state Thingiverse would answer with. */
async function start(headers: Record<string, string>, clientId = "a1b2c3d4e5f6a7b8c9d0") {
  const res = await request(app).patch(PATH).set(headers).send({ client_id: clientId });
  expect(res.status).toBe(200);
  return new URL(res.body.authorize_url as string);
}

describe("thingiverseSignInFrom", () => {
  it("reads the token and state from the address Thingiverse sends the browser to", () => {
    expect(
      thingiverseSignInFrom(
        `https://www.thingiverse.com/#redirect_uri=https%3A%2F%2Fwww.thingiverse.com%2F&state=thingport.abc&access_token=${TOKEN}`,
      ),
    ).toEqual({ token: TOKEN, state: "thingport.abc" });
  });

  it("falls back to the query when the fragment holds no token", () => {
    expect(thingiverseSignInFrom(`https://www.thingiverse.com/?state=thingport.abc&access_token=${TOKEN}#top`)).toEqual(
      {
        token: TOKEN,
        state: "thingport.abc",
      },
    );
    expect(thingiverseSignInFrom(`https://www.thingiverse.com/?access_token=${TOKEN}`)).toEqual({
      token: TOKEN,
      state: null,
    });
  });

  it("takes a token on its own, and nothing else", () => {
    expect(thingiverseSignInFrom(`  ${TOKEN} `)).toEqual({ token: TOKEN, state: null });
    expect(thingiverseSignInFrom("https://www.thingiverse.com/")).toBeNull();
    expect(thingiverseSignInFrom("https://www.thingiverse.com/#access_token=")).toBeNull();
    expect(thingiverseSignInFrom("hello")).toBeNull();
  });
});

describe("a user's own Thingiverse sign-in", () => {
  let user: { headers: Record<string, string>; id: string };
  let other: { headers: Record<string, string>; id: string };

  beforeAll(async () => {
    user = await register("user");
    other = await register("other");
  });

  beforeEach(async () => {
    me.mockReset();
    me.mockResolvedValue({ username: "maker" });
    await setThingiverseAccessToken(null);
    for (const { headers } of [user, other]) await request(app).patch(PATH).set(headers).send({ token: null });
  });

  afterAll(async () => {
    await setThingiverseAccessToken(null);
  });

  it("asks Thingiverse to allow the user's own app, coming back to thingiverse.com", async () => {
    const url = await start(user.headers);
    expect(url.origin + url.pathname).toBe("https://www.thingiverse.com/login/oauth/authorize");
    expect(url.searchParams.get("client_id")).toBe("a1b2c3d4e5f6a7b8c9d0");
    expect(url.searchParams.get("redirect_uri")).toBe("https://www.thingiverse.com/");
    expect(url.searchParams.get("response_type")).toBe("token");
    expect(url.searchParams.get("state")).toMatch(/^thingport\.[0-9a-f]{32}$/);
    // Started isn't signed in.
    expect((await request(app).get(PATH).set(user.headers)).body).toEqual({
      status: "disconnected",
      account: null,
      pending: true,
      timedOut: false,
    });

    const refused = await request(app).patch(PATH).set(user.headers).send({ client_id: "not one!" });
    expect(refused.status).toBe(422);
  });

  it("takes the token Grab lifts only for the sign-in this user started", async () => {
    const state = (await start(user.headers)).searchParams.get("state")!;

    const wrong = await request(app).patch(PATH).set(user.headers).send({ access_token: TOKEN, state: "thingport.x" });
    expect(wrong.status).toBe(422);
    // Someone else's sign-in can't answer it either.
    const elsewhere = await request(app).patch(PATH).set(other.headers).send({ access_token: TOKEN, state });
    expect(elsewhere.status).toBe(422);
    expect(me).not.toHaveBeenCalled();

    const saved = await request(app).patch(PATH).set(user.headers).send({ access_token: TOKEN, state });
    expect(saved.status).toBe(200);
    expect(saved.body).toEqual({ configured: true, account: "maker" });
    expect(me).toHaveBeenCalledWith(TOKEN);
    expect((await request(app).get(PATH).set(user.headers)).body).toEqual({
      status: "connected",
      account: "maker",
      pending: false,
      timedOut: false,
    });

    // Answered once: the same state doesn't sign in again.
    const again = await request(app).patch(PATH).set(user.headers).send({ access_token: TOKEN, state });
    expect(again.status).toBe(422);
  });

  it("takes a pasted address or token, and says when there's none in it", async () => {
    const pasted = await request(app)
      .patch(PATH)
      .set(user.headers)
      .send({ token: `https://www.thingiverse.com/#state=thingport.old&access_token=${TOKEN}` });
    expect(pasted.body).toEqual({ configured: true, account: "maker" });

    const bare = await request(app).patch(PATH).set(other.headers).send({ token: TOKEN });
    expect(bare.status).toBe(200);

    const none = await request(app).patch(PATH).set(user.headers).send({ token: "https://www.thingiverse.com/" });
    expect(none.status).toBe(422);
    // The one that works stays.
    expect((await request(app).get(PATH).set(user.headers)).body.status).toBe("connected");
  });

  it("keeps no token Thingiverse turns down or can't be asked about", async () => {
    me.mockRejectedValueOnce(new ThingiverseAuthError());
    expect((await request(app).patch(PATH).set(user.headers).send({ token: TOKEN })).status).toBe(422);
    me.mockRejectedValueOnce(new Error("Thingiverse answered HTTP 502"));
    expect((await request(app).patch(PATH).set(user.headers).send({ token: TOKEN })).status).toBe(503);
    expect((await request(app).get(PATH).set(user.headers)).body.status).toBe("disconnected");
  });

  it("forgets the sign-in", async () => {
    await request(app).patch(PATH).set(user.headers).send({ token: TOKEN });
    const forgotten = await request(app).patch(PATH).set(user.headers).send({ token: null });
    expect(forgotten.body).toEqual({ configured: false });
    expect((await request(app).get(PATH).set(user.headers)).body.status).toBe("disconnected");
  });

  it("is what the user's reads go with while the instance has no App Token, until Thingiverse turns it down", async () => {
    expect(await thingiverseReadToken(user.id)).toBeNull();
    await request(app).patch(PATH).set(user.headers).send({ token: TOKEN });
    expect(await thingiverseReadToken(user.id)).toEqual({ token: TOKEN, own: true });
    // Only the user's own.
    expect(await thingiverseReadToken(other.id)).toBeNull();

    await setThingiverseAccessToken("instance-token");
    expect(await thingiverseReadToken(user.id)).toEqual({ token: "instance-token", own: false });
    await setThingiverseAccessToken(null);

    await rejectThingiverseUserToken(user.id, TOKEN);
    expect(await thingiverseReadToken(user.id)).toBeNull();
    expect((await request(app).get(PATH).set(user.headers)).body).toEqual({
      status: "expired",
      account: "maker",
      pending: false,
      timedOut: false,
    });
  });

  it("lets every user save their own, unlike the instance's App Token", async () => {
    expect((await request(app).patch(PATH).set(user.headers).send({ token: TOKEN })).status).toBe(200);
    expect((await request(app).patch("/api/providers/thingiverse/connection").set(user.headers).send({})).status).toBe(
      403,
    );
  });

  it("keeps the user's reads on the sign-in that works while a new one is started", async () => {
    await request(app).patch(PATH).set(user.headers).send({ token: TOKEN });
    await start(user.headers, "f0e1d2c3b4a5f6e7d8c9");
    expect(await thingiverseReadToken(user.id)).toEqual({ token: TOKEN, own: true });
    expect((await request(app).get(PATH).set(user.headers)).body).toEqual({
      status: "connected",
      account: "maker",
      pending: true,
      timedOut: false,
    });
  });

  it("keeps no sign-in that changed while Thingiverse was asked about it, leaving the change", async () => {
    await request(app).patch(PATH).set(user.headers).send({ token: TOKEN });
    // Forgotten in another tab meanwhile.
    me.mockImplementationOnce(async () => {
      await request(app).patch(PATH).set(user.headers).send({ token: null });
      return { username: "maker" };
    });
    expect((await request(app).patch(PATH).set(user.headers).send({ token: NEWER })).status).toBe(409);
    expect((await request(app).get(PATH).set(user.headers)).body.status).toBe("disconnected");

    // Forgotten again while one is pasted in from signed out: the same empty sign-in, but written since.
    me.mockImplementationOnce(async () => {
      await request(app).patch(PATH).set(user.headers).send({ token: null });
      return { username: "maker" };
    });
    expect((await request(app).patch(PATH).set(user.headers).send({ token: TOKEN })).status).toBe(409);
    expect((await request(app).get(PATH).set(user.headers)).body.status).toBe("disconnected");

    // Grab answering one sign-in twice keeps it once; the other answer finds it answered.
    const state = (await start(user.headers)).searchParams.get("state")!;
    me.mockImplementationOnce(async () => {
      const again = await request(app).patch(PATH).set(user.headers).send({ access_token: NEWER, state });
      expect(again.status).toBe(200);
      return { username: "maker" };
    });
    const first = await request(app).patch(PATH).set(user.headers).send({ access_token: TOKEN, state });
    expect(first.status).toBe(409);
    expect(await thingiverseReadToken(user.id)).toEqual({ token: NEWER, own: true });
  });

  it("says a sign-in started and left unanswered past its time timed out, the one before still in use", async () => {
    await request(app).patch(PATH).set(user.headers).send({ token: TOKEN });
    await start(user.headers);
    const connection = await readConnection<{ pending: { at: number } }>(user.id, "thingiverse", "publish");
    const secret = {
      ...connection!.secret!,
      pending: { ...connection!.secret!.pending, at: Date.now() - 31 * 60_000 },
    };
    await writeConnection(user.id, "thingiverse", { secret }, "publish");
    expect((await request(app).get(PATH).set(user.headers)).body).toEqual({
      status: "connected",
      account: "maker",
      pending: false,
      timedOut: true,
    });
  });

  it("marks a refused token turned down while a new sign-in is started", async () => {
    await request(app).patch(PATH).set(user.headers).send({ token: TOKEN });
    await start(user.headers);
    await rejectThingiverseUserToken(user.id, TOKEN);
    expect((await request(app).get(PATH).set(user.headers)).body.status).toBe("expired");
    // Not one saved since.
    await request(app).patch(PATH).set(user.headers).send({ token: NEWER });
    await rejectThingiverseUserToken(user.id, TOKEN);
    expect((await request(app).get(PATH).set(user.headers)).body.status).toBe("connected");
  });

  describe("when Thingiverse turns a sign-in down", () => {
    const originalFetch = global.fetch;
    const refused = () => new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 });
    const status = async () => (await request(app).get(PATH).set(user.headers)).body.status as string;

    afterEach(() => {
      global.fetch = originalFetch;
    });

    it("marks the token it was read with, not one saved since", async () => {
      await request(app).patch(PATH).set(user.headers).send({ token: TOKEN });
      // The user connects again while the read is out.
      global.fetch = vi.fn<typeof fetch>(async () => {
        await request(app).patch(PATH).set(user.headers).send({ token: NEWER });
        return refused();
      });
      await expect(thingiverseDetails.read(user.id, "123")).rejects.toThrow(/connect your account again/);
      expect(await thingiverseReadToken(user.id)).toEqual({ token: NEWER, own: true });

      const err = await thingiverseImport.mapError(user.id, new ThingiverseAuthError(), {
        token: NEWER,
        own: true,
        userId: user.id,
      });
      expect((err as Error).message).toMatch(/connect your account again/);
      expect(await status()).toBe("expired");
    });

    it("leaves the user's own sign-in alone when it's the App Token, and keeps its words", async () => {
      await request(app).patch(PATH).set(user.headers).send({ token: TOKEN });
      await setThingiverseAccessToken("instance-token");
      const err = await thingiverseImport.mapError(user.id, new ThingiverseAuthError(), {
        token: "instance-token",
        own: false,
        userId: user.id,
      });
      expect((err as Error).message).toBe(new ThingiverseAuthError().message);
      expect(await status()).toBe("connected");

      // An App Token an admin has replaced since is still the App Token.
      await setThingiverseAccessToken("newer-instance-token");
      const older = await thingiverseImport.mapError(user.id, new ThingiverseAuthError(), {
        token: "instance-token",
        own: false,
        userId: user.id,
      });
      expect((older as Error).message).toBe(new ThingiverseAuthError().message);
    });

    it("holds the user's syncs at once when it's their own, and leaves an App Token's refusal an error", async () => {
      await request(app).patch(PATH).set(user.headers).send({ token: TOKEN });
      global.fetch = vi.fn<typeof fetch>(async () => refused());
      const sync = {
        userId: user.id,
        provider: "thingiverse",
        externalId: "42",
        sourceUrl: "https://www.thingiverse.com/maker/collections/42",
      } as never;
      const own = await thingiverseSync.fetchListing(sync).catch((err: unknown) => err);
      expect(thingiverseSync.rejected?.is(own)).toBe(true);
      expect(await status()).toBe("expired");

      await setThingiverseAccessToken("instance-token");
      const instance = await thingiverseSync.fetchListing(sync).catch((err: unknown) => err);
      expect(instance).toBeInstanceOf(ThingiverseAuthError);
      expect(thingiverseSync.rejected?.is(instance)).toBe(false);
    });

    it("marks it from browsing, its likes included, and the licence re-read too", async () => {
      await request(app).patch(PATH).set(user.headers).send({ token: TOKEN });
      global.fetch = vi.fn<typeof fetch>(async () => refused());
      await expect(thingiverseBrowse.card(user.id, { externalId: "42" } as never)).rejects.toThrow(
        /connect your account again/,
      );
      expect(await status()).toBe("expired");

      await writeConnection(user.id, "thingiverse", { accountName: "maker" });
      // Its collections read, then its likes turn the sign-in down.
      global.fetch = vi.fn<typeof fetch>(async (input) =>
        String(input).includes("/collections") ? new Response("[]", { status: 200 }) : refused(),
      );
      await request(app).patch(PATH).set(user.headers).send({ token: TOKEN });
      await expect(thingiverseBrowse.cards(user.id)).rejects.toThrow(/connect your account again/);
      expect(await status()).toBe("expired");

      await request(app).patch(PATH).set(user.headers).send({ token: TOKEN });
      // The public page, read once the API turns the token down.
      global.fetch = vi.fn<typeof fetch>(async (input) =>
        String(input).startsWith("https://api.thingiverse.com/") ? refused() : new Response("", { status: 404 }),
      );
      expect(await readThingiverseLicense(user.id, "123", { notes: null })).toBeNull();
      expect(await status()).toBe("expired");
    });
  });
});
