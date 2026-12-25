import http from "node:http";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import {
  DEFAULT_AI_CATEGORIZATION_PREFS,
  setAiCategorizationPrefs,
  type AiCategorizationPrefs,
} from "../src/services/settingsService";
import { createAiConnection, type AiConnectionInput } from "../src/services/aiConnectionService";
import {
  aiCategoryPaths,
  categorizePrint,
  setAiCategorizationRetryDelayForTest,
  suggestMappedCategory,
} from "../src/services/aiCategorizationService";

const moves = vi.hoisted(() => ({ fail: false }));
vi.mock("../src/services/printService", async (original) => {
  const actual = await original<typeof import("../src/services/printService")>();
  return {
    ...actual,
    relocatePrint: (...args: Parameters<typeof actual.relocatePrint>) =>
      moves.fail ? Promise.reject(new Error("disk full")) : actual.relocatePrint(...args),
  };
});

const app = createApp();
const stamp = Date.now();
const STL = "solid test\nendsolid test";
let token: string;
let userId: string;
let userNumber = 0;
let printNumber = 0;
let categoryNumber = 0;
const createdPrints: string[] = [];
const createdCategories: string[] = [];
const createdUsers: string[] = [];
let provider: http.Server | null = null;
let providerRequests = 0;
let providerInFlight = 0;
let providerMaxInFlight = 0;

type ProviderAnswer = { category_id: string | null; confidence: number; reason: string };
type ProviderReply =
  | ProviderAnswer
  | {
      status: number;
      headers?: Record<string, string>;
      content?: ProviderAnswer | string;
      finishReason?: string;
      usage?: Record<string, unknown>;
      never?: boolean;
    };
type ProviderHandler = (body: Record<string, unknown>) => ProviderReply | Promise<ProviderReply>;

type User = { id: string; token: string };

function auth(value = token) {
  return { Authorization: `Bearer ${value}` };
}

function isAnswer(reply: ProviderReply): reply is ProviderAnswer {
  return "category_id" in reply;
}

function promptText(body: Record<string, unknown>): string {
  return (body.messages as { content: { text: string }[] }[])[0].content[0].text;
}

// Handlers answer with real category ids for readability; the provider answers with a candidate's path, so
// translate an id into the path the prompt lists. An id the prompt doesn't list becomes a path that isn't there.
async function candidatePath(body: Record<string, unknown>, categoryId: string): Promise<string> {
  const row = await prisma.category.findUnique({ where: { id: categoryId } });
  const path = row ? (await aiCategoryPaths(row.userId)).get(categoryId) : undefined;
  const listed = path !== undefined && promptText(body).split("\n").includes(path);
  return listed ? path : "Not a candidate";
}

async function toProviderJson(body: Record<string, unknown>, answer: ProviderAnswer) {
  const { category_id: categoryId, ...rest } = answer;
  return { category: categoryId === null ? null : await candidatePath(body, categoryId), ...rest };
}

async function toProviderText(body: Record<string, unknown>, text: string): Promise<string> {
  let out = text.replace(/"category_id":null/g, '"category":null');
  for (const [match, categoryId] of text.matchAll(/"category_id":"([^"]+)"/g)) {
    out = out.replace(match, `"category":${JSON.stringify(await candidatePath(body, categoryId))}`);
  }
  return out;
}

async function startProvider(handler: ProviderHandler) {
  providerRequests = 0;
  providerInFlight = 0;
  providerMaxInFlight = 0;
  await new Promise<void>((resolve) => {
    provider = http.createServer(async (req, res) => {
      providerRequests++;
      providerInFlight++;
      providerMaxInFlight = Math.max(providerMaxInFlight, providerInFlight);
      const chunks: Buffer[] = [];
      try {
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
        const reply = await handler(body);
        if (!isAnswer(reply) && reply.never) return;
        const status = isAnswer(reply) ? 200 : reply.status;
        const headers = isAnswer(reply) ? {} : reply.headers || {};
        const content = isAnswer(reply)
          ? reply
          : (reply.content ?? { category_id: null, confidence: 1, reason: "none" });
        res.writeHead(status, { "content-type": "application/json", ...headers });
        const text =
          typeof content === "string"
            ? await toProviderText(body, content)
            : JSON.stringify(await toProviderJson(body, content));
        const finishReason = isAnswer(reply) ? "stop" : (reply.finishReason ?? "stop");
        const usage = isAnswer(reply) ? undefined : reply.usage;
        // An error's body is the provider's own, not an answer.
        res.end(
          status >= 400
            ? text
            : JSON.stringify({ choices: [{ message: { content: text }, finish_reason: finishReason }], usage }),
        );
      } catch (error) {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: error instanceof Error ? error.message : "provider failed" }));
      } finally {
        providerInFlight--;
      }
    });
    provider.listen(0, "127.0.0.1", resolve);
  });
  const address = provider.address();
  if (!address || typeof address === "string") throw new Error("Provider did not bind a TCP port");
  return `http://127.0.0.1:${address.port}/v1`;
}

async function stopProvider() {
  if (!provider) return;
  provider.closeAllConnections?.();
  await new Promise<void>((resolve) => provider!.close(() => resolve()));
  provider = null;
}

// What the models manager sends; by default only uncategorized models, as before folders and manual ones could be picked.
function runScope(include: Partial<Record<"uncategorized" | "folders" | "ai" | "rule" | "manual", boolean>> = {}) {
  const scope = { uncategorized: true, folders: false, ai: false, rule: false, manual: false, ...include };
  return Object.fromEntries(Object.entries(scope).map(([key, value]) => [`include_${key}`, value]));
}

/** One AI, the default, and categorization turned on with it. */
async function enable(baseUrl: string, patch: Partial<AiCategorizationPrefs & AiConnectionInput> = {}) {
  const { mode = "suggest", threshold = 0.8, onImport = false, sendImage = false, ...connection } = patch;
  await prisma.aiConnection.deleteMany();
  const created = await createAiConnection({
    baseUrl,
    apiKey: null,
    model: "local",
    timeoutMs: 1000,
    concurrency: 1,
    reasoningEffort: null,
    ...connection,
  });
  await setAiCategorizationPrefs({ enabled: true, mode, threshold, onImport, sendImage, aiConnectionId: null });
  return created;
}

async function disable() {
  await prisma.aiConnection.deleteMany();
  await setAiCategorizationPrefs(DEFAULT_AI_CATEGORIZATION_PREFS);
}

async function categoryFor(ownerId: string, name: string, kind = "category") {
  // Unique, so a test's answer maps to exactly one candidate path in the prompt.
  const row = await prisma.category.create({ data: { userId: ownerId, name: `${name} ${categoryNumber++}`, kind } });
  createdCategories.push(row.id);
  return row;
}

async function category(name: string, kind = "category") {
  return categoryFor(userId, name, kind);
}

async function printFor(
  ownerId: string,
  categoryId: string | null = null,
  categorySource: "MANUAL" | "RULE" | "AI" | "LEGACY" | null = null,
  patch: { name?: string; title?: string; notes?: string } = {},
) {
  const name = patch.name ?? `Model ${printNumber++}`;
  const row = await prisma.print.create({
    data: {
      userId: ownerId,
      name,
      nameNormalized: name.toLowerCase(),
      title: patch.title ?? null,
      notes: patch.notes ?? null,
      categoryId,
      categorySource,
    },
  });
  createdPrints.push(row.id);
  return row;
}

async function print(
  categoryId: string | null = null,
  categorySource: "MANUAL" | "RULE" | "AI" | "LEGACY" | null = null,
  patch: { name?: string; title?: string; notes?: string } = {},
) {
  return printFor(userId, categoryId, categorySource, patch);
}

async function newUser(): Promise<User> {
  const email = `ai-categorization-${stamp}-${userNumber++}@example.com`;
  const registered = await request(app)
    .post("/api/register")
    .send({ displayName: `AI categorization ${userNumber}`, email, password: "password123" });
  createdUsers.push(registered.body.user.id);
  return { id: registered.body.user.id, token: registered.body.token };
}

async function waitForRun(value: string) {
  for (let i = 0; i < 100; i++) {
    const response = await request(app).get("/api/ai-categorization/run").set(auth(value));
    if (!response.body.run?.running) return response;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("AI categorization run did not finish");
}

async function waitFor(check: () => boolean | Promise<boolean>, message: string) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(message);
}

beforeAll(async () => {
  const email = `ai-categorization-${stamp}@example.com`;
  const registered = await request(app)
    .post("/api/register")
    .send({ displayName: "AI categorization", email, password: "password123" });
  token = registered.body.token;
  userId = registered.body.user.id;
  await prisma.user.update({ where: { id: userId }, data: { role: "ADMIN" } });
  token = (await request(app).post("/api/login").send({ email, password: "password123" })).body.token;
  // AIs and the categorization settings are instance-wide, so each test starts without any.
  await disable();
});

afterEach(async () => {
  setAiCategorizationRetryDelayForTest();
  await stopProvider();
  await disable();
});

afterAll(async () => {
  await prisma.print.deleteMany({ where: { id: { in: createdPrints } } });
  await prisma.category.deleteMany({ where: { id: { in: createdCategories } } });
  await prisma.user.deleteMany({ where: { id: { in: [userId, ...createdUsers] } } });
});

describe("AI categorization", () => {
  it("keeps API keys write-only and exposes legacy category provenance", async () => {
    const baseUrl = await startProvider(() => ({ category_id: null, confidence: 1, reason: "none" }));
    const added = await request(app)
      .post("/api/settings/ai-connections")
      .set(auth())
      .send({ base_url: baseUrl, model: "local-model", api_key: "private-key" });
    expect(added.status).toBe(201);
    expect(added.body).toMatchObject({ base_url: baseUrl, model: "local-model", has_api_key: true });
    expect(JSON.stringify(added.body)).not.toContain("private-key");
    const listed = await request(app).get("/api/settings/ai-connections").set(auth());
    expect(listed.body).toHaveLength(1);
    expect(JSON.stringify(listed.body)).not.toContain("private-key");
    const prefs = await request(app)
      .patch("/api/settings/ai-categorization")
      .set(auth())
      .send({ enabled: true, mode: "auto" });
    expect(prefs.body).toEqual({
      enabled: true,
      mode: "auto",
      threshold: 0.8,
      on_import: true,
      send_image: false,
      ai_connection_id: null,
    });

    const legacyCategory = await category("Legacy");
    const legacy = await print(legacyCategory.id, "LEGACY");
    const detail = await request(app).get(`/api/print/${legacy.id}`).set(auth());
    expect(detail.body.category_source).toBe("legacy");
  });

  it("hides suggestions and refuses work while switched off, and keeps them for when it's back on", async () => {
    const target = await category("Switch target");
    const baseUrl = await startProvider(() => ({ category_id: target.id, confidence: 0.6, reason: "fits" }));
    await enable(baseUrl);
    const model = await print();
    await request(app).post(`/api/print/${model.id}/recategorize`).set(auth()).send({});
    const shown = await request(app).get(`/api/print/${model.id}`).set(auth());
    expect(shown.body.ai_suggestion).toMatchObject({ category_id: target.id });

    await request(app).patch("/api/settings/ai-categorization").set(auth()).send({ enabled: false });
    expect((await request(app).get("/api/ai-categorization/status").set(auth())).body.enabled).toBe(false);
    expect((await request(app).get(`/api/print/${model.id}`).set(auth())).body.ai_suggestion).toBeNull();
    const refused = await request(app).post(`/api/print/${model.id}/recategorize`).set(auth()).send({});
    expect(refused.status).toBe(503);

    await request(app).patch("/api/settings/ai-categorization").set(auth()).send({ enabled: true });
    expect((await request(app).get(`/api/print/${model.id}`).set(auth())).body.ai_suggestion).toMatchObject({
      category_id: target.id,
    });
  });

  it("lets AI replace a provider's mapped suggestion, or clear it when nothing fits", async () => {
    const mapped = await category("Mapped by a provider");
    const better = await category("AI's pick");
    const answers: ProviderAnswer[] = [
      { category_id: better.id, confidence: 0.6, reason: "fits" },
      { category_id: null, confidence: 0, reason: "nothing fits" },
    ];
    const replaced = await print();
    const cleared = await print();
    for (const model of [replaced, cleared]) {
      await suggestMappedCategory({ ...model, aiRejectedCategoryIds: [] }, mapped.id, "makerworld");
    }
    const suggestionOf = async (id: string) =>
      (await request(app).get(`/api/print/${id}`).set(auth())).body.ai_suggestion;
    expect(await suggestionOf(replaced.id)).toMatchObject({ category_id: mapped.id, provider: "makerworld" });

    await enable(await startProvider(() => answers.shift()!));
    // A request for this one model waits for the owner's answer, as with an AI suggestion...
    const refused = await request(app)
      .post(`/api/print/${replaced.id}/recategorize`)
      .set(auth())
      .send({ background: true });
    expect(refused.body.code).toBe("suggestion_pending");
    // ...and a run goes ahead.
    await categorizePrint(userId, replaced.id, { source: "run" });
    await categorizePrint(userId, cleared.id, { source: "run" });

    expect(await suggestionOf(replaced.id)).toMatchObject({ category_id: better.id, provider: null });
    expect(await suggestionOf(cleared.id)).toBeNull();
  });

  it("reads settings saved when off was a mode", async () => {
    for (const [mode, enabled] of [
      ["off", false],
      ["auto", true],
    ] as const) {
      await prisma.setting.upsert({
        where: { key: "ai_categorization" },
        create: { key: "ai_categorization", value: { mode, threshold: 0.7 } },
        update: { value: { mode, threshold: 0.7 } },
      });
      const read = await request(app).get("/api/settings/ai-categorization").set(auth());
      expect(read.body).toMatchObject({ enabled, mode: mode === "off" ? "suggest" : mode, threshold: 0.7 });
    }
  });

  it("adds an AI only after it answers, and tests unsaved values", async () => {
    const deadUrl = await startProvider(() => ({ category_id: null, confidence: 1, reason: "none" }));
    await stopProvider();
    const tested = await request(app)
      .post("/api/settings/ai-connections/test")
      .set(auth())
      .send({ base_url: deadUrl, model: "local-model", timeout_ms: 1000 });
    expect(tested.body).toMatchObject({ ok: false, error: expect.stringContaining("Could not reach the AI provider") });
    const refused = await request(app)
      .post("/api/settings/ai-connections")
      .set(auth())
      .send({ base_url: deadUrl, model: "local-model", timeout_ms: 1000 });
    expect(refused.status).toBe(422);
    expect(refused.body.code).toBe("ai_connection_failed");
    expect((await request(app).get("/api/settings/ai-connections").set(auth())).body).toEqual([]);

    // A test makes one attempt rather than retrying a failing provider.
    const failingUrl = await startProvider(() => ({ status: 500 }));
    const failing = await request(app)
      .post("/api/settings/ai-connections/test")
      .set(auth())
      .send({ base_url: failingUrl, model: "local-model" });
    expect(failing.body).toMatchObject({ ok: false, error: "AI provider returned HTTP 500" });
    expect(providerRequests).toBe(1);
    await stopProvider();

    const liveUrl = await startProvider(() => ({ category_id: null, confidence: 1, reason: "none" }));
    const draft = await request(app)
      .post("/api/settings/ai-connections/test")
      .set(auth())
      .send({ base_url: liveUrl, model: "local-model" });
    expect(draft.body).toMatchObject({ ok: true, model: "local-model" });
    // A bare origin gets /v1 added, as Ollama and most local servers need.
    const saved = await request(app)
      .post("/api/settings/ai-connections")
      .set(auth())
      .send({ base_url: liveUrl.replace(/\/v1$/, "/"), model: "local-model" });
    expect(saved.status).toBe(201);
    expect(saved.body).toMatchObject({ base_url: liveUrl, is_default: true });

    // An edit that changes where it connects is tested too; one that doesn't isn't.
    await stopProvider();
    const moved = await request(app)
      .patch(`/api/settings/ai-connections/${saved.body.id}`)
      .set(auth())
      .send({ base_url: deadUrl });
    expect(moved.status).toBe(422);
    const tuned = await request(app)
      .patch(`/api/settings/ai-connections/${saved.body.id}`)
      .set(auth())
      .send({ concurrency: 2, reasoning_effort: "low" });
    expect(tuned.body).toMatchObject({ base_url: liveUrl, concurrency: 2, reasoning_effort: "low" });
  });

  it("makes exactly one of two AIs added at the same moment the default", async () => {
    const fields = {
      apiKey: null,
      timeoutMs: 1000,
      concurrency: 1,
      reasoningEffort: null,
      baseUrl: "http://127.0.0.1:9/v1",
    };
    const added = await Promise.all([
      createAiConnection({ ...fields, model: "first" }),
      createAiConnection({ ...fields, model: "second" }),
    ]);
    expect(added.filter((ai) => ai.isDefault)).toHaveLength(1);
    expect(new Set(added.map((ai) => ai.position)).size).toBe(2);
  });

  it("makes the first AI the default, moves the role on delete, and lets categorization pick one", async () => {
    const defaultUrl = await startProvider(() => ({ category_id: null, confidence: 1, reason: "default" }));
    const first = await enable(defaultUrl);
    const fields = { apiKey: null, timeoutMs: 1000, concurrency: 1, reasoningEffort: null };
    const second = await createAiConnection({ ...fields, baseUrl: "http://127.0.0.1:9/v1", model: "other" });
    expect([first.isDefault, second.isDefault]).toEqual([true, false]);

    const made = await request(app).post(`/api/settings/ai-connections/${second.id}/default`).set(auth());
    expect(made.body.is_default).toBe(true);
    const listed = await request(app).get("/api/settings/ai-connections").set(auth());
    expect(listed.body.map((ai: { is_default: boolean }) => ai.is_default)).toEqual([false, true]);

    // Categorization set to the first one uses it, not the default.
    await request(app).patch("/api/settings/ai-categorization").set(auth()).send({ ai_connection_id: first.id });
    const used = await request(app)
      .post(`/api/print/${(await print()).id}/recategorize`)
      .set(auth())
      .send({});
    expect(used.status).toBe(200);
    expect(providerRequests).toBe(1);

    // Deleting the AI it was set to sends it back to the default; deleting the default hands the role on.
    expect((await request(app).delete(`/api/settings/ai-connections/${first.id}`).set(auth())).status).toBe(204);
    expect((await request(app).get("/api/settings/ai-categorization").set(auth())).body.ai_connection_id).toBeNull();
    const third = await createAiConnection({ ...fields, baseUrl: defaultUrl, model: "third" });
    await request(app).delete(`/api/settings/ai-connections/${second.id}`).set(auth());
    const remaining = await request(app).get("/api/settings/ai-connections").set(auth());
    expect(remaining.body).toMatchObject([{ id: third.id, is_default: true }]);

    // Deleting the last model switches the features off.
    await request(app).delete(`/api/settings/ai-connections/${third.id}`).set(auth());
    expect((await request(app).get("/api/settings/ai-categorization").set(auth())).body.enabled).toBe(false);

    const unknown = await request(app)
      .patch("/api/settings/ai-categorization")
      .set(auth())
      .send({ ai_connection_id: "nope" });
    expect(unknown.status).toBe(404);
  });

  it("lists the provider's models for the settings form, with the saved key when none is typed", async () => {
    const seen: { path: string; authorization?: string }[] = [];
    let status = 200;
    const server = http.createServer((req, res) => {
      seen.push({ path: req.url ?? "", authorization: req.headers.authorization });
      res.writeHead(status, { "content-type": "application/json" });
      res.end(
        JSON.stringify({ object: "list", data: [{ id: "qwen3:8b" }, { id: "gemma3:4b" }, { id: "qwen3:8b" }, 7] }),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Server did not bind a TCP port");
    const baseUrl = `http://127.0.0.1:${address.port}/v1`;
    try {
      const saved = await createAiConnection({
        baseUrl,
        apiKey: "sk-saved",
        model: "qwen3:8b",
        timeoutMs: 1000,
        concurrency: 1,
        reasoningEffort: null,
      });
      const listed = await request(app).post("/api/settings/ai-connections/models").set(auth()).send({ id: saved.id });
      // Sorted, without duplicates or entries that aren't models.
      expect(listed.body).toEqual({ ok: true, models: ["gemma3:4b", "qwen3:8b"] });
      expect(seen[0]).toEqual({ path: "/v1/models", authorization: "Bearer sk-saved" });

      // Typed values win, so the list follows the form before it's saved.
      await request(app)
        .post("/api/settings/ai-connections/models")
        .set(auth())
        .send({ base_url: baseUrl, api_key: null });
      expect(seen[1].authorization).toBeUndefined();

      status = 401;
      const refused = await request(app).post("/api/settings/ai-connections/models").set(auth()).send({ id: saved.id });
      expect(refused.body).toEqual({ ok: false, error: "AI provider returned HTTP 401" });

      const member = await newUser();
      const forbidden = await request(app).post("/api/settings/ai-connections/models").set(auth(member.token)).send({});
      expect(forbidden.status).toBe(403);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("waits before retrying 429 responses both without and with Retry-After", async () => {
    const target = await category("Retry target");
    const withoutHeader = await startProvider(() =>
      providerRequests === 1 ? { status: 429 } : { category_id: target.id, confidence: 1, reason: "retry worked" },
    );
    await enable(withoutHeader, { mode: "auto" });
    const first = await print();
    const started = Date.now();
    const retried = await request(app).post(`/api/print/${first.id}/recategorize`).set(auth()).send({});
    expect(retried.status).toBe(200);
    expect(Date.now() - started).toBeGreaterThanOrEqual(900);
    expect(providerRequests).toBe(2);

    await stopProvider();
    const withHeader = await startProvider(() =>
      providerRequests === 1
        ? { status: 429, headers: { "retry-after": "1" } }
        : { category_id: target.id, confidence: 1, reason: "retry worked" },
    );
    await enable(withHeader, { mode: "auto" });
    const second = await print();
    const withRetryAfterStarted = Date.now();
    const retryAfter = await request(app).post(`/api/print/${second.id}/recategorize`).set(auth()).send({});
    expect(retryAfter.status).toBe(200);
    expect(Date.now() - withRetryAfterStarted).toBeGreaterThanOrEqual(900);
    expect(providerRequests).toBe(2);
  });

  it("maps timeouts and repeated 500s to ai_failed, but does not retry a 400", async () => {
    setAiCategorizationRetryDelayForTest(async () => undefined);
    const target = await category("Failure target");
    const timeoutUrl = await startProvider(() => ({ status: 200, never: true }));
    await enable(timeoutUrl, { timeoutMs: 20 });
    const timedOut = await print();
    const timeout = await request(app).post(`/api/print/${timedOut.id}/recategorize`).set(auth()).send({});
    expect(timeout.status).toBe(502);
    expect(timeout.body.code).toBe("ai_failed");
    expect(timeout.body.error).toBe("AI provider failed: The AI provider did not answer within 0 s");
    expect(providerRequests).toBe(3);

    await stopProvider();
    const serverErrorUrl = await startProvider(() => ({ status: 500 }));
    await enable(serverErrorUrl);
    const serverError = await print();
    const failed = await request(app).post(`/api/print/${serverError.id}/recategorize`).set(auth()).send({});
    expect(failed.status).toBe(502);
    expect(failed.body.code).toBe("ai_failed");
    expect(providerRequests).toBe(3);

    await stopProvider();
    const badRequestUrl = await startProvider(() => ({ status: 400 }));
    await enable(badRequestUrl);
    const badRequest = await print();
    const notRetried = await request(app).post(`/api/print/${badRequest.id}/recategorize`).set(auth()).send({});
    expect(notRetried.status).toBe(502);
    expect(notRetried.body.code).toBe("ai_failed");
    expect(notRetried.body.error).toBe("AI provider failed: AI provider returned HTTP 400");
    expect(providerRequests).toBe(1);
    expect(target.id).toBeTruthy();
  });

  it("accepts fenced answers, truncates reasons, and rejects invalid classifications", async () => {
    const target = await category("Output target");
    const longReason = "r".repeat(301);
    const replies: ProviderReply[] = [
      { category_id: null, confidence: 1, reason: "none" },
      {
        status: 200,
        content: `\`\`\`json\n${JSON.stringify({ category_id: target.id, confidence: 50, reason: longReason })}\n\`\`\``,
      },
      { status: 200, content: '{"category_id":null,"confidence":NaN,"reason":"bad"}' },
      { category_id: target.id, confidence: 1.1, reason: "bad" },
      { category_id: "not-a-candidate", confidence: 1, reason: "bad" },
    ];
    let schema: Record<string, unknown> | null = null;
    let prompt = "";
    const baseUrl = await startProvider((body) => {
      schema = body.response_format as Record<string, unknown>;
      prompt = promptText(body);
      return replies.shift()!;
    });
    await enable(baseUrl, { mode: "suggest" });

    const noMatch = await request(app)
      .post(`/api/print/${(await print()).id}/recategorize`)
      .set(auth())
      .send({});
    expect(noMatch.body.outcome).toBe("no_match");

    const fenced = await request(app)
      .post(`/api/print/${(await print()).id}/recategorize`)
      .set(auth())
      .send({});
    expect(fenced.status).toBe(200);
    expect(fenced.body).toMatchObject({ outcome: "suggested", print: { ai_suggestion: { category_id: target.id } } });
    expect(fenced.body.print.ai_suggestion.reason).toHaveLength(300);
    // Answered as a whole percentage, which some providers do despite the 0-1 range.
    expect(fenced.body.print.ai_suggestion.confidence).toBe(0.5);
    expect(JSON.stringify(schema)).toContain('"maxLength":300');
    // Candidates are answered by path: a near-identical id or a number from a long list is easy to get wrong.
    expect(JSON.stringify(schema)).not.toContain(target.id);
    expect(JSON.stringify(schema)).toContain(JSON.stringify(target.name));
    // The shared part goes first, so a provider can reuse the prefix; the model's own details come last.
    expect(prompt.indexOf("Candidates:")).toBeLessThan(prompt.indexOf("Title:"));
    // The reason is generated before the answer.
    const properties = (schema as unknown as { json_schema: { schema: { properties: object } } }).json_schema.schema
      .properties;
    expect(Object.keys(properties)[0]).toBe("reason");

    for (let i = 0; i < 3; i++) {
      const invalid = await request(app)
        .post(`/api/print/${(await print()).id}/recategorize`)
        .set(auth())
        .send({});
      expect(invalid.status).toBe(502);
      expect(invalid.body.code).toBe("ai_failed");
    }
  });

  it("matches a path answered with different case or spacing, but nothing else", async () => {
    const target = await category("Path match target");
    const replies: ProviderReply[] = [
      {
        status: 200,
        content: `{"category":${JSON.stringify(`  ${target.name.toUpperCase()} `)},"confidence":0.9,"reason":"x"}`,
      },
      { status: 200, content: `{"category":${JSON.stringify(`${target.name} extra`)},"confidence":0.9,"reason":"x"}` },
    ];
    const baseUrl = await startProvider(() => replies.shift()!);
    await enable(baseUrl);

    const loose = await request(app)
      .post(`/api/print/${(await print()).id}/recategorize`)
      .set(auth())
      .send({});
    expect(loose.body).toMatchObject({ outcome: "suggested", print: { ai_suggestion: { category_id: target.id } } });
    const other = await request(app)
      .post(`/api/print/${(await print()).id}/recategorize`)
      .set(auth())
      .send({});
    expect(other.status).toBe(502);
    expect(other.body.error).toBe("AI provider failed: AI provider returned a category outside the candidate list");
  });

  it("explains an answer cut off by the token limit instead of a JSON parse position", async () => {
    const target = await category("Cut off target");
    // A reason filled to its 300-character limit, cut before the closing brace: what a small max_tokens produced.
    const cut = `{"reason":"${"r".repeat(300)}","category_id":"${target.id}"`;
    const replies: ProviderReply[] = [
      {
        status: 200,
        content: cut,
        finishReason: "length",
        usage: { completion_tokens: 1024, completion_tokens_details: { reasoning_tokens: 900 } },
      },
      { status: 200, content: cut },
      { status: 200, content: '{"category_id":null,"confidence":1,"reason":"fine"}', finishReason: "length" },
    ];
    let maxTokens: unknown;
    const baseUrl = await startProvider((body) => {
      maxTokens = body.max_tokens;
      return replies.shift()!;
    });
    await enable(baseUrl);
    const warnings: string[] = [];
    vi.spyOn(console, "warn").mockImplementation((line: unknown) => void warnings.push(String(line)));

    const cutPrint = await print();
    const limited = await request(app).post(`/api/print/${cutPrint.id}/recategorize`).set(auth()).send({});
    vi.restoreAllMocks();
    expect(limited.status).toBe(502);
    expect(limited.body.error).toBe("AI provider failed: AI provider cut the answer off at its token limit");
    // The log says why, for which model, and how the token budget went: the run status only keeps the last error.
    const answerLine = warnings.find((line) => line.includes("provider answer unusable"));
    expect(answerLine).toContain(`print=${cutPrint.id}`);
    expect(answerLine).toContain("finish_reason=length");
    expect(answerLine).toContain("completion_tokens=1024");
    expect(answerLine).toContain("reasoning_tokens=900");
    expect(answerLine).toContain("answer_chars=");
    expect(answerLine).toContain(`answer_end=`);
    const failureLine = warnings.find((line) => line.includes("model categorization failed"));
    expect(failureLine).toContain(`print=${cutPrint.id}`);
    expect(failureLine).toContain("source=request");
    // Leaves room for a full-length reason and the JSON around it.
    expect(maxTokens).toBeGreaterThanOrEqual(1024);

    // A provider that doesn't report finish_reason still gets a readable error.
    const unreported = await request(app)
      .post(`/api/print/${(await print()).id}/recategorize`)
      .set(auth())
      .send({});
    expect(unreported.status).toBe(502);
    expect(unreported.body.error).toBe("AI provider failed: AI provider returned an answer that is not valid JSON");
    expect(unreported.body.error).not.toContain("position");

    // A complete answer that still reports the limit is used: a cut-off object never parses.
    const completeAtLimit = await request(app)
      .post(`/api/print/${(await print()).id}/recategorize`)
      .set(auth())
      .send({});
    expect(completeAtLimit.status).toBe(200);
    expect(completeAtLimit.body.outcome).toBe("no_match");
    expect(providerRequests).toBe(3);
  });

  it("reads an answer wrapped in markdown or prose by a provider that ignores response_format", async () => {
    const target = await category("Wrapped target");
    const answer = `{"reason":"fits","category_id":"${target.id}","confidence":0.9}`;
    const replies: ProviderReply[] = [
      // What Xiaomi MiMo sent back: the object in bold.
      { status: 200, content: `**${answer}**` },
      { status: 200, content: `Here is my answer:\n${answer}\nHope this helps.` },
      // Braces in prose around something that still isn't JSON: a clear failure, not a crash.
      { status: 200, content: "I think {it is a tool} but {not sure}" },
    ];
    const baseUrl = await startProvider(() => replies.shift()!);
    await enable(baseUrl);

    for (const wrapped of ["bold", "prose"]) {
      const response = await request(app)
        .post(`/api/print/${(await print()).id}/recategorize`)
        .set(auth())
        .send({});
      // The label rides along so a failure says which wrapping broke.
      expect({ wrapped, status: response.status }).toEqual({ wrapped, status: 200 });
      expect({ wrapped, ...response.body }).toMatchObject({
        wrapped,
        outcome: "suggested",
        print: { ai_suggestion: { category_id: target.id } },
      });
    }

    const notJson = await request(app)
      .post(`/api/print/${(await print()).id}/recategorize`)
      .set(auth())
      .send({});
    expect(notJson.status).toBe(502);
    expect(notJson.body.error).toBe("AI provider failed: AI provider returned an answer that is not valid JSON");
  });

  it("logs a run's start, each failed model and the totals", async () => {
    const runner = await newUser();
    await categoryFor(runner.id, "Run log target");
    const failing = await printFor(runner.id);
    const fine = await printFor(runner.id);
    const baseUrl = await startProvider(async (body) =>
      promptText(body).includes(failing.name)
        ? { status: 200, content: "not json" }
        : { category_id: null, confidence: 1, reason: "none" },
    );
    await enable(baseUrl);
    const lines: string[] = [];
    for (const stream of ["log", "warn", "error"] as const) {
      vi.spyOn(console, stream).mockImplementation((line: unknown) => void lines.push(String(line)));
    }
    try {
      const started = await request(app).post("/api/ai-categorization/run").set(auth(runner.token)).send(runScope());
      expect(started.status).toBe(202);
      await waitForRun(runner.token);
      await waitFor(() => lines.some((line) => line.includes("run finished")), "run finish was not logged");
    } finally {
      vi.restoreAllMocks();
    }
    expect(lines.find((line) => line.includes("run started"))).toContain(`user=${runner.id}`);
    expect(lines.find((line) => line.includes("run selected models"))).toContain("total=2");
    const failedLine = lines.find((line) => line.includes("model categorization failed"));
    expect(failedLine).toContain(`print=${failing.id}`);
    expect(failedLine).toContain("source=run");
    expect(failedLine).toContain("not valid JSON");
    expect(lines.find((line) => line.includes(`print=${fine.id}`) && line.includes("model categorized"))).toContain(
      "outcome=no_match",
    );
    const finished = lines.find((line) => line.includes("run finished"))!;
    expect(finished).toMatch(/WARN .*run finished with failures/);
    expect(finished).toContain("total=2");
    expect(finished).toContain("failed=1");
    expect(finished).toContain("no_match=1");
    // The owner may have left the page: the totals also arrive as a notification.
    await waitFor(
      async () => (await prisma.notification.count({ where: { userId: runner.id, type: "ai" } })) === 1,
      "run finish was not notified",
    );
    expect(await prisma.notification.findFirst({ where: { userId: runner.id, type: "ai" } })).toMatchObject({
      title: "AI categorization finished 2 models",
      // Nothing was suggested or kept, so those aren't mentioned.
      body:
        "1 model has no fitting category. 1 model couldn't be categorized. " +
        "Last error: AI provider returned an answer that is not valid JSON",
    });
  });

  it("categorizes one model in the background, folders included, and notifies the outcome", async () => {
    const owner = await newUser();
    const target = await categoryFor(owner.id, "Background target");
    const folder = await categoryFor(owner.id, "Background folder", "folder");
    const inFolder = await printFor(owner.id, folder.id, "MANUAL", { name: "Folder model" });
    const manual = await printFor(owner.id, target.id, "MANUAL", { name: "Hand-picked model" });
    const unreadable = await printFor(owner.id, null, null, { name: "Unreadable answer model" });
    const baseUrl = await startProvider(async (body) =>
      promptText(body).includes(unreadable.name)
        ? { status: 200, content: "not json" }
        : { category_id: target.id, confidence: 0.6, reason: "fits the target" },
    );
    await enable(baseUrl);
    const recategorize = (id: string) =>
      request(app).post(`/api/print/${id}/recategorize`).set(auth(owner.token)).send({ background: true });
    const notifications = () =>
      prisma.notification.findMany({ where: { userId: owner.id, type: "ai" }, orderBy: { createdAt: "asc" } });

    // A manual category is still confirmed before anything is queued.
    const refused = await recategorize(manual.id);
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("manual_category");

    expect((await recategorize(inFolder.id)).status).toBe(202);
    await waitFor(async () => (await notifications()).length === 1, "the suggestion was not notified");
    expect((await notifications())[0]).toMatchObject({
      title: `AI suggests ${target.name} for "Folder model"`,
      body: "fits the target",
      internalPath: `/models/${inFolder.id}`,
    });
    // Another one waits until this one is accepted or rejected.
    const again = await recategorize(inFolder.id);
    expect(again.status).toBe(409);
    expect(again.body.code).toBe("suggestion_pending");
    // Accepting takes the model out of its folder.
    const accepted = await request(app).post(`/api/print/${inFolder.id}/ai-suggestion/accept`).set(auth(owner.token));
    expect(accepted.body.print).toMatchObject({ category_id: target.id, category_kind: "category" });

    expect((await recategorize(unreadable.id)).status).toBe(202);
    await waitFor(async () => (await notifications()).length === 2, "the failure was not notified");
    expect((await notifications())[1]).toMatchObject({
      title: 'Couldn\'t categorize "Unreadable answer model"',
      body: "AI provider returned an answer that is not valid JSON",
    });
  });

  it("sends the connection's reasoning effort, and nothing when it is left to the provider", async () => {
    const bodies: Record<string, unknown>[] = [];
    const baseUrl = await startProvider((body) => {
      bodies.push(body);
      return { category_id: null, confidence: 1, reason: "none" };
    });
    const connection = await enable(baseUrl);
    const recategorize = async () =>
      (
        await request(app)
          .post(`/api/print/${(await print()).id}/recategorize`)
          .set(auth())
          .send({})
      ).status;

    const setEffort = (reasoning_effort: unknown) =>
      request(app).patch(`/api/settings/ai-connections/${connection.id}`).set(auth()).send({ reasoning_effort });

    expect(await recategorize()).toBe(200);
    expect(bodies[0]).not.toHaveProperty("reasoning_effort");

    // gpt-oss can't stop reasoning and ignores "none", so it needs one of the others.
    for (const effort of ["none", "low", "medium", "high"]) {
      const set = await setEffort(effort);
      expect(set.status).toBe(200);
      expect(set.body.reasoning_effort).toBe(effort);
      expect(await recategorize()).toBe(200);
      expect(bodies.at(-1)?.reasoning_effort).toBe(effort);
    }

    expect((await setEffort("max")).status).toBe(400);
    const cleared = await setEffort(null);
    expect(cleared.body.reasoning_effort).toBeNull();
    expect(await recategorize()).toBe(200);
    expect(bodies.at(-1)).not.toHaveProperty("reasoning_effort");
  });

  it("asks again without reasoning_effort when a strict provider rejects it, and remembers that", async () => {
    const bodies: Record<string, unknown>[] = [];
    // What OpenAI answers for a model that doesn't reason.
    const baseUrl = await startProvider((body) => {
      bodies.push(body);
      return "reasoning_effort" in body
        ? { status: 400, content: "Unsupported parameter: 'reasoning_effort' is not supported with this model." }
        : { category_id: null, confidence: 1, reason: "none" };
    });
    await enable(baseUrl, { reasoningEffort: "low" });
    const recategorize = async () =>
      (
        await request(app)
          .post(`/api/print/${(await print()).id}/recategorize`)
          .set(auth())
          .send({})
      ).status;

    expect(await recategorize()).toBe(200);
    expect(bodies.map((body) => "reasoning_effort" in body)).toEqual([true, false]);
    expect(await recategorize()).toBe(200);
    expect(bodies.map((body) => "reasoning_effort" in body)).toEqual([true, false, false]);
  });

  it("saves and uses an OpenAI model that takes neither max_tokens nor a temperature (#599)", async () => {
    const bodies: Record<string, unknown>[] = [];
    // gpt-6-luna's answers, one refusal at a time.
    const baseUrl = await startProvider((body) => {
      bodies.push(body);
      const message =
        "max_tokens" in body
          ? "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead."
          : "temperature" in body
            ? "Unsupported value: 'temperature' does not support 0 with this model. Only the default (1) value is supported."
            : null;
      return message
        ? { status: 400, content: JSON.stringify({ error: { message } }) }
        : { category_id: null, confidence: 1, reason: "none" };
    });
    const saved = await request(app)
      .post("/api/settings/ai-connections")
      .set(auth())
      .send({ base_url: baseUrl, model: "gpt-6-luna", reasoning_effort: "none" });
    expect(saved.status).toBe(201);
    expect(saved.body.vision).toBe(true);
    expect(bodies).toHaveLength(3);
    expect(bodies[0]).toMatchObject({ temperature: 0, max_tokens: expect.any(Number) });
    // Only what it turned down is gone: the effort it was given still goes along.
    expect(bodies[2]).toMatchObject({ max_completion_tokens: bodies[0].max_tokens, reasoning_effort: "none" });
    expect(bodies[2]).not.toHaveProperty("max_tokens");
    expect(bodies[2]).not.toHaveProperty("temperature");

    // Remembered: the next request is right the first time.
    const again = await request(app).post("/api/settings/ai-connections/test").set(auth()).send({ id: saved.body.id });
    expect(again.body.ok).toBe(true);
    expect(bodies).toHaveLength(4);
  });

  it("still sends an effort the model takes after it turned another one down", async () => {
    const efforts: unknown[] = [];
    const baseUrl = await startProvider((body) => {
      efforts.push(body.reasoning_effort);
      return body.reasoning_effort === "none"
        ? {
            status: 400,
            content: JSON.stringify({
              error: { message: "Unsupported value: 'none' is not supported.", param: "reasoning_effort" },
            }),
          }
        : { category_id: null, confidence: 1, reason: "none" };
    });
    const test = (reasoning_effort: string) =>
      request(app)
        .post("/api/settings/ai-connections/test")
        .set(auth())
        .send({ base_url: baseUrl, model: "gpt-6.2-sol", reasoning_effort });
    expect((await test("none")).body.ok).toBe(true);
    expect((await test("low")).body.ok).toBe(true);
    expect(efforts).toEqual(["none", undefined, "low"]);
  });

  it("says why the provider turned a request down, without the key", async () => {
    let reply: ProviderReply = { status: 400 };
    const baseUrl = await startProvider(() => reply);
    const errorFor = async (status: number, body: unknown) => {
      reply = { status, content: typeof body === "string" ? body : JSON.stringify(body) };
      const res = await request(app)
        .post("/api/settings/ai-connections/test")
        .set(auth())
        .send({ base_url: baseUrl, model: "missing", api_key: "sk-secret-1" });
      return res.body.error as string;
    };
    expect(await errorFor(404, { error: { message: "No model missing for sk-secret-1" } })).toBe(
      "AI provider returned HTTP 404: No model missing for [redacted]",
    );
    expect(await errorFor(429, { error: "Quota used up" })).toBe("AI provider returned HTTP 429: Quota used up");
    expect(await errorFor(502, "<html>Bad gateway</html>")).toBe("AI provider returned HTTP 502");
    expect(await errorFor(401, { error: { message: "Incorrect API key provided: sk-se***t-1" } })).toBe(
      "The AI provider rejected the API key (HTTP 401)",
    );
    // A restricted key is the right one, without the right to do this.
    expect(await errorFor(401, { error: { message: "Missing scopes: api.responses.write" } })).toBe(
      "AI provider returned HTTP 401: Missing scopes: api.responses.write",
    );
  });

  it("treats a 400 that isn't about reasoning as a failed request, not a rejected reasoning_effort", async () => {
    const bodies: Record<string, unknown>[] = [];
    const baseUrl = await startProvider((body) => {
      bodies.push(body);
      return { status: 400, content: "The model `missing` does not exist" };
    });
    await enable(baseUrl, { reasoningEffort: "none" });
    for (let i = 0; i < 2; i++) {
      const failed = await request(app)
        .post(`/api/print/${(await print()).id}/recategorize`)
        .set(auth())
        .send({});
      expect(failed.status).toBe(502);
    }
    // Neither asked again without it, nor stopped sending it.
    expect(bodies.map((body) => "reasoning_effort" in body)).toEqual([true, true]);
  });

  it("numbers categories that share a path, so each answer means one of them", async () => {
    const owner = await newUser();
    const [, second] = await Promise.all(
      [0, 1].map((position) =>
        prisma.category.create({ data: { userId: owner.id, name: "Twin", kind: "category", position } }),
      ),
    );
    const model = await printFor(owner.id);
    let prompt = "";
    const baseUrl = await startProvider((body) => {
      prompt = promptText(body);
      return { status: 200, content: '{"reason":"the second twin","category":"Twin (2)","confidence":0.9}' };
    });
    await enable(baseUrl);

    const response = await request(app).post(`/api/print/${model.id}/recategorize`).set(auth(owner.token)).send({});
    expect(response.body).toMatchObject({ outcome: "suggested", print: { ai_suggestion: { category_id: second.id } } });
    expect(prompt.split("\n")).toEqual(expect.arrayContaining(["Twin", "Twin (2)"]));
  });

  it("tells the provider a model's current category", async () => {
    const current = await category("Current hint");
    const prompts: string[] = [];
    const baseUrl = await startProvider((body) => {
      prompts.push(promptText(body));
      return { category_id: null, confidence: 1, reason: "none" };
    });
    await enable(baseUrl);
    await request(app)
      .post(`/api/print/${(await print(current.id, "LEGACY")).id}/recategorize`)
      .set(auth())
      .send({});
    await request(app)
      .post(`/api/print/${(await print()).id}/recategorize`)
      .set(auth())
      .send({});
    expect(prompts[0]).toContain(`Current category: ${current.name}`);
    expect(prompts[1]).not.toContain("Current category:");
  });

  it("preserves hyphens in plain-text prompt descriptions", async () => {
    const target = await category("Hyphen target");
    let prompt = "";
    const baseUrl = await startProvider((body) => {
      const messages = body.messages as { content: { text: string }[] }[];
      prompt = messages[0].content[0].text;
      return { category_id: target.id, confidence: 1, reason: "fits" };
    });
    await enable(baseUrl, { mode: "auto" });
    const model = await print(null, null, { notes: "- heading\n3-in-1 tool" });
    const result = await request(app).post(`/api/print/${model.id}/recategorize`).set(auth()).send({});
    expect(result.status).toBe(200);
    expect(prompt).toContain("3-in-1 tool");
  });

  it("never changes MANUAL categories unless explicitly forced and clears a pending suggestion manually", async () => {
    const target = await category("Target");
    const manual = await category("Manual");
    const baseUrl = await startProvider(() => ({ category_id: target.id, confidence: 0.99, reason: "matches" }));
    await enable(baseUrl, { mode: "auto" });
    const model = await print(manual.id, "MANUAL");
    const denied = await request(app).post(`/api/print/${model.id}/recategorize`).set(auth()).send({});
    expect(denied.status).toBe(409);
    expect(denied.body.code).toBe("manual_category");
    const forced = await request(app).post(`/api/print/${model.id}/recategorize`).set(auth()).send({ force: true });
    expect(forced.status).toBe(200);
    expect(forced.body).toMatchObject({ outcome: "applied", print: { category_id: target.id, category_source: "ai" } });

    await enable(baseUrl, { mode: "suggest" });
    const suggested = await print();
    await request(app).post(`/api/print/${suggested.id}/recategorize`).set(auth()).send({});
    const cleared = await request(app)
      .post(`/api/print/${suggested.id}/category`)
      .set(auth())
      .send({ category_id: manual.id });
    expect(cleared.status).toBe(200);
    expect(cleared.body.print.ai_suggestion).toBeNull();
  });

  it("suggests below threshold, supports bulk actions, and handles deleted suggestion categories", async () => {
    const first = await category("First");
    const second = await category("Second");
    const staleCategory = await category("Stale");
    const received: unknown[] = [];
    const baseUrl = await startProvider((body) => {
      received.push(body);
      const categoryId = received.length === 1 ? first.id : received.length === 4 ? staleCategory.id : second.id;
      return { category_id: categoryId, confidence: 0.3, reason: "review" };
    });
    await enable(baseUrl, { mode: "auto" });
    const model = await print();
    const suggested = await request(app).post(`/api/print/${model.id}/recategorize`).set(auth()).send({});
    expect(suggested.body).toMatchObject({ outcome: "suggested", print: { ai_suggestion: { category_id: first.id } } });
    const bulk = await request(app)
      .post("/api/ai-categorization/suggestions/bulk")
      .set(auth())
      .send({ action: "reject", print_ids: [model.id] });
    expect(bulk.body).toMatchObject({ accepted: 0, rejected: 1, failed: 0 });
    const repeated = await request(app).post(`/api/print/${model.id}/recategorize`).set(auth()).send({});
    expect(repeated.body).toMatchObject({ outcome: "suggested", print: { ai_suggestion: { category_id: second.id } } });
    expect(promptText(received[1] as Record<string, unknown>)).not.toContain(first.name);

    const accepted = await print();
    await request(app).post(`/api/print/${accepted.id}/recategorize`).set(auth()).send({});
    const acceptedBulk = await request(app)
      .post("/api/ai-categorization/suggestions/bulk")
      .set(auth())
      .send({ action: "accept", print_ids: [accepted.id] });
    expect(acceptedBulk.body).toMatchObject({ accepted: 1, rejected: 0, failed: 0 });

    const stale = await print();
    await request(app).post(`/api/print/${stale.id}/recategorize`).set(auth()).send({});
    await prisma.category.delete({ where: { id: staleCategory.id } });
    const staleAccept = await request(app).post(`/api/print/${stale.id}/ai-suggestion/accept`).set(auth()).send({});
    expect(staleAccept.status).toBe(409);
    expect(staleAccept.body.code).toBe("stale");
  });

  it("numbers the name of an accepted model the category already has one by", async () => {
    const target = await category("Target");
    const twin = await print(target.id, "MANUAL", { name: "Twin" });
    const baseUrl = await startProvider(() => ({ category_id: target.id, confidence: 0.95, reason: "fits" }));
    await enable(baseUrl, { mode: "auto" });
    const model = await print(null, null, { name: "Twin" });
    // Auto mode can't file it under a name the category has, so it waits for review.
    const suggested = await request(app).post(`/api/print/${model.id}/recategorize`).set(auth()).send({});
    expect(suggested.body).toMatchObject({ outcome: "suggested", print: { category_id: null } });

    const accepted = await request(app).post(`/api/print/${model.id}/ai-suggestion/accept`).set(auth()).send({});
    expect(accepted.status).toBe(200);
    expect(accepted.body.print).toMatchObject({ category_id: target.id, name: "Twin (2)", ai_suggestion: null });
    expect(await prisma.print.findUniqueOrThrow({ where: { id: twin.id } })).toMatchObject({ name: "Twin" });
  });

  it("files a model in its category when its files can't follow", async () => {
    const target = await category("Target");
    const baseUrl = await startProvider(() => ({ category_id: target.id, confidence: 0.9, reason: "fits" }));
    await enable(baseUrl);
    const model = await print();
    await request(app).post(`/api/print/${model.id}/recategorize`).set(auth()).send({});

    moves.fail = true;
    try {
      const accepted = await request(app).post(`/api/print/${model.id}/ai-suggestion/accept`).set(auth()).send({});
      expect(accepted.status).toBe(200);
      expect(accepted.body.print).toMatchObject({ category_id: target.id, ai_suggestion: null });

      await enable(baseUrl, { mode: "auto" });
      const auto = await print();
      const applied = await request(app).post(`/api/print/${auto.id}/recategorize`).set(auth()).send({});
      expect(applied.status).toBe(200);
      expect(applied.body).toMatchObject({ outcome: "applied", print: { category_id: target.id } });
    } finally {
      moves.fail = false;
    }
  });

  it("discards an in-flight answer when a user categorizes manually", async () => {
    const target = await category("AI target");
    const manual = await category("Manual winner");
    let release!: () => void;
    let arrived!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const providerStarted = new Promise<void>((resolve) => {
      arrived = resolve;
    });
    const baseUrl = await startProvider(async () => {
      arrived();
      await held;
      return { category_id: target.id, confidence: 1, reason: "late" };
    });
    await enable(baseUrl, { mode: "auto", timeoutMs: 5000 });
    const model = await print();
    const pending = request(app)
      .post(`/api/print/${model.id}/recategorize`)
      .set(auth())
      .send({})
      .then((response) => response);
    await providerStarted;
    const chosen = await request(app)
      .post(`/api/print/${model.id}/category`)
      .set(auth())
      .send({ category_id: manual.id });
    expect(chosen.status).toBe(200);
    release();
    const completed = await pending;
    expect(completed.body.outcome).toBe("unchanged");
    expect(completed.body.print).toMatchObject({ category_id: manual.id, category_source: "manual" });
  });

  it("does not block imports when a provider is down and skips prints created with a category", async () => {
    setAiCategorizationRetryDelayForTest(async () => undefined);
    const assigned = await category("Assigned on upload");
    const downUrl = await startProvider(() => ({ status: 500 }));
    await enable(downUrl, { onImport: true });
    const manualUpload = await request(app)
      .post("/api/upload")
      .set(auth())
      .field("category_id", assigned.id)
      .attach("files", Buffer.from(STL), "manual.stl");
    expect(manualUpload.status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(providerRequests).toBe(0);

    const uncategorizedUpload = await request(app)
      .post("/api/upload")
      .set(auth())
      .attach("files", Buffer.from(STL), "uncategorized.stl");
    expect(uncategorizedUpload.status).toBe(200);
    await waitFor(() => providerRequests === 3, "import hook did not retry its failed provider call");
  });

  it("isolates candidate categories and suggestion lists by user", async () => {
    const owner = await newUser();
    const other = await newUser();
    const ownCategory = await categoryFor(owner.id, "Owned category");
    const ownFolder = await categoryFor(owner.id, "Owned folder", "folder");
    const otherCategory = await categoryFor(other.id, "Other category");
    const bodies: Record<string, unknown>[] = [];
    const baseUrl = await startProvider((body) => {
      bodies.push(body);
      return {
        category_id: promptText(body).includes(ownCategory.name) ? ownCategory.id : otherCategory.id,
        confidence: 0.2,
        reason: "review",
      };
    });
    await enable(baseUrl);
    const ownPrint = await printFor(owner.id);
    const otherPrint = await printFor(other.id);
    await request(app).post(`/api/print/${ownPrint.id}/recategorize`).set(auth(owner.token)).send({});
    await request(app).post(`/api/print/${otherPrint.id}/recategorize`).set(auth(other.token)).send({});
    expect(promptText(bodies[0])).toContain(ownCategory.name);
    expect(promptText(bodies[0])).not.toContain(ownFolder.name);
    expect(promptText(bodies[0])).not.toContain(otherCategory.name);

    const suggestions = await request(app).get("/api/ai-categorization/suggestions").set(auth(owner.token));
    expect(suggestions.body.total).toBe(1);
    expect(suggestions.body.items.map((item: { id: string }) => item.id)).toEqual([ownPrint.id]);
  });

  it("honors run scope, rejects duplicate starts, and cancels", async () => {
    const runner = await newUser();
    const target = await categoryFor(runner.id, "Run target");
    const folder = await categoryFor(runner.id, "Run folder", "folder");
    await printFor(runner.id);
    await printFor(runner.id, target.id, "AI");
    await printFor(runner.id, target.id, "RULE");
    await printFor(runner.id, target.id, "LEGACY");
    await printFor(runner.id, target.id, "MANUAL");
    await printFor(runner.id, folder.id, "AI");
    const baseUrl = await startProvider(() => ({ category_id: null, confidence: 1, reason: "none" }));
    await enable(baseUrl);

    const counts = await request(app).get("/api/ai-categorization/run").set(auth(runner.token));
    expect(counts.body.counts).toMatchObject({ uncategorized: 1, ai: 1, rule: 1, legacy: 1, manual: 1, folder: 1 });
    const onlyUncategorized = await request(app)
      .post("/api/ai-categorization/run")
      .set(auth(runner.token))
      .send(runScope());
    expect(onlyUncategorized.status).toBe(202);
    const firstRun = await waitForRun(runner.token);
    expect(firstRun.body.run).toMatchObject({ total: 1, done: 1, failed: 0 });
    expect(providerRequests).toBe(1);

    // Older categories go with the manual ones: nothing recorded whether they were picked by hand.
    for (const [include, total] of [
      [{ uncategorized: false, folders: true }, 1],
      [{ uncategorized: false, manual: true }, 2],
    ] as const) {
      expect(
        (await request(app).post("/api/ai-categorization/run").set(auth(runner.token)).send(runScope(include))).status,
      ).toBe(202);
      expect((await waitForRun(runner.token)).body.run).toMatchObject({ total, done: total, failed: 0 });
    }

    let release!: () => void;
    let arrived!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const arrivedAtProvider = new Promise<void>((resolve) => {
      arrived = resolve;
    });
    await stopProvider();
    const heldUrl = await startProvider(async () => {
      arrived();
      await held;
      return { category_id: null, confidence: 1, reason: "none" };
    });
    await enable(heldUrl);
    const started = await request(app)
      .post("/api/ai-categorization/run")
      .set(auth(runner.token))
      .send(runScope({ folders: true, ai: true, rule: true, manual: true }));
    expect(started.status).toBe(202);
    await arrivedAtProvider;
    const duplicate = await request(app)
      .post("/api/ai-categorization/run")
      .set(auth(runner.token))
      .send(runScope({ folders: true, ai: true, rule: true, manual: true }));
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.code).toBe("running");
    const cancelled = await request(app).post("/api/ai-categorization/run/cancel").set(auth(runner.token)).send({});
    expect(cancelled.body.run.cancelled).toBe(true);
    release();
    const stopped = await waitForRun(runner.token);
    expect(stopped.body.run).toMatchObject({ total: 6, done: 1, cancelled: true, failed: 0 });
  });

  it("counts manual and folder conflicts raised mid-run as completed work", async () => {
    const runner = await newUser();
    const target = await categoryFor(runner.id, "Conflict target");
    const folder = await categoryFor(runner.id, "Conflict folder", "folder");
    const first = await printFor(runner.id);
    const changedToManual = await printFor(runner.id);
    const changedToFolder = await printFor(runner.id);
    let release!: () => void;
    let arrived!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const arrivedAtProvider = new Promise<void>((resolve) => {
      arrived = resolve;
    });
    const baseUrl = await startProvider(async () => {
      arrived();
      await held;
      return { category_id: null, confidence: 1, reason: "none" };
    });
    await enable(baseUrl);
    await request(app).post("/api/ai-categorization/run").set(auth(runner.token)).send(runScope());
    await arrivedAtProvider;
    await prisma.print.update({
      where: { id: changedToManual.id },
      data: { categoryId: target.id, categorySource: "MANUAL" },
    });
    await prisma.print.update({
      where: { id: changedToFolder.id },
      data: { categoryId: folder.id, categorySource: "AI" },
    });
    release();
    const stopped = await waitForRun(runner.token);
    expect(first.id).toBeTruthy();
    expect(stopped.body.run).toMatchObject({ total: 3, done: 3, failed: 0, last_error: null });
    expect(providerRequests).toBe(1);
  });

  it("stops a run after five consecutive provider failures", async () => {
    setAiCategorizationRetryDelayForTest(async () => undefined);
    const runner = await newUser();
    await categoryFor(runner.id, "Failure target");
    for (let i = 0; i < 6; i++) await printFor(runner.id);
    const baseUrl = await startProvider(() => ({ status: 500 }));
    await enable(baseUrl);
    const started = await request(app).post("/api/ai-categorization/run").set(auth(runner.token)).send(runScope());
    expect(started.status).toBe(202);
    const stopped = await waitForRun(runner.token);
    expect(stopped.body.run).toMatchObject({ total: 6, done: 5, failed: 5 });
    expect(stopped.body.run.last_error).toContain("5 consecutive failures");
    expect(providerRequests).toBe(15);
  });

  it("stops a run when AI is disabled while it is in progress", async () => {
    const runner = await newUser();
    await categoryFor(runner.id, "Disable target");
    await printFor(runner.id);
    await printFor(runner.id);
    let release!: () => void;
    let arrived!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const arrivedAtProvider = new Promise<void>((resolve) => {
      arrived = resolve;
    });
    const baseUrl = await startProvider(async () => {
      arrived();
      await held;
      return { category_id: null, confidence: 1, reason: "none" };
    });
    await enable(baseUrl);
    await request(app).post("/api/ai-categorization/run").set(auth(runner.token)).send(runScope());
    await arrivedAtProvider;
    await setAiCategorizationPrefs({ enabled: false });
    release();
    const stopped = await waitForRun(runner.token);
    expect(stopped.body.run).toMatchObject({ total: 2, done: 2, failed: 0 });
    expect(stopped.body.run.last_error).toContain("disabled");
  });

  it("uses the global concurrency limit for simultaneous recategorization", async () => {
    const runner = await newUser();
    const target = await categoryFor(runner.id, "Concurrent target");
    const baseUrl = await startProvider(async () => {
      await new Promise((resolve) => setTimeout(resolve, 40));
      return { category_id: target.id, confidence: 1, reason: "fits" };
    });
    await enable(baseUrl, { mode: "auto", concurrency: 1 });
    const models = await Promise.all([printFor(runner.id), printFor(runner.id), printFor(runner.id)]);
    const responses = await Promise.all(
      models.map((model) => request(app).post(`/api/print/${model.id}/recategorize`).set(auth(runner.token)).send({})),
    );
    expect(responses.map((response) => response.status)).toEqual([200, 200, 200]);
    expect(providerMaxInFlight).toBe(1);
  });
});
