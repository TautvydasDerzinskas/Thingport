import fs from "node:fs/promises";
import { prisma } from "../db";
import type { ReasoningEffort } from "@prisma/client";
import type { Logger } from "../logger";
import { previewImagePath } from "./previewImageService";
import { aiPreviewJpeg } from "./imageProcessing";
import type { AiProvider } from "./aiConnectionService";
import { askClaude } from "./aiAnthropicClient";
import { parseAnswerJson } from "./aiAnswerJson";

/** What one request to a provider needs, saved or only typed into the settings form. */
export type ProviderSettings = Omit<AiProvider, "baseUrl" | "model" | "concurrency"> & {
  baseUrl: string | null;
  model: string | null;
};

export type ProviderContent = ({ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } })[];

// Per AI: each provider has its own limit, and a slow one shouldn't hold up another, whichever feature asks.
const slots = new Map<string, { active: number; waiters: (() => void)[] }>();
let retryDelay = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

/** The pause before asking a provider again, which tests shorten. */
export function waitToRetry(milliseconds: number): Promise<void> {
  return retryDelay(milliseconds);
}

/** Keeps timeout and retry tests fast without changing production backoff behavior. */
export function setAiRetryDelayForTest(delay?: (milliseconds: number) => Promise<void>): void {
  retryDelay = delay ?? ((milliseconds) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));
}

export async function limited<T>(key: string, limit: number, task: () => Promise<T>): Promise<T> {
  let slot = slots.get(key);
  if (!slot) {
    slot = { active: 0, waiters: [] };
    slots.set(key, slot);
  }
  // A waiter can be woken while another request takes the slot first, so it retries acquisition.
  if (slot.active >= limit) {
    await new Promise<void>((resolve) => slot.waiters.push(resolve));
    return limited(key, limit, task);
  }
  slot.active++;
  try {
    return await task();
  } finally {
    slot.active--;
    slot.waiters.shift()?.();
  }
}

export function noSecretError(error: unknown): Error {
  if (error instanceof Error) return new Error(error.message.replace(/Bearer\s+\S+/gi, "Bearer [redacted]"));
  return new Error("AI provider request failed");
}

/** What a failed fetch means to an admin; fetch itself only says "fetch failed" or "aborted". */
export function readableNetworkError(error: unknown, waited: { timeoutMs: number; stalled?: boolean }): unknown {
  if (error instanceof Error && error.name === "AbortError")
    return new Error(
      waited.stalled
        ? `The AI provider stopped answering for ${Math.round(waited.timeoutMs / 1000)} s`
        : `The AI provider did not answer within ${Math.round(waited.timeoutMs / 1000)} s`,
    );
  if (error instanceof TypeError) return new Error("Could not reach the AI provider. Check the API base URL.");
  return error;
}

/** The model's first preview image, small enough for a provider, when sending it is turned on. */
export async function previewPart(
  printId: string,
  enabled: boolean,
): Promise<{ type: "image_url"; image_url: { url: string } } | null> {
  if (!enabled) return null;
  const image = await prisma.previewImage.findFirst({
    where: { printId },
    orderBy: { position: "asc" },
    include: { print: { select: { assetsPath: true } } },
  });
  if (!image) return null;
  try {
    const data = await aiPreviewJpeg(await fs.readFile(previewImagePath(image.id, image.print.assetsPath)));
    return { type: "image_url", image_url: { url: `data:image/jpeg;base64,${data.toString("base64")}` } };
  } catch {
    return null;
  }
}

export function chatUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
}

type ChatBody = {
  choices?: { message?: { content?: unknown }; finish_reason?: unknown }[];
  usage?: { completion_tokens?: unknown; completion_tokens_details?: { reasoning_tokens?: unknown } };
};

/**
 * Puts a streamed answer back together as the one-piece answer would have been. Every piece, thinking included,
 * tells `onPiece` the provider is still at it.
 */
async function readStream(response: Response, onPiece: () => void): Promise<ChatBody> {
  const reader = response.body?.getReader();
  if (!reader) return {};
  const decoder = new TextDecoder();
  let pending = "";
  let content = "";
  let finishReason: unknown;
  let usage: ChatBody["usage"];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    onPiece();
    pending += decoder.decode(value, { stream: true });
    const lines = pending.split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) {
      const data = line.trim().replace(/^data:\s*/, "");
      if (!data || data === "[DONE]" || !line.trim().startsWith("data:")) continue;
      try {
        const chunk = JSON.parse(data) as {
          choices?: { delta?: { content?: unknown }; finish_reason?: unknown }[];
          usage?: ChatBody["usage"];
        };
        const piece = chunk.choices?.[0]?.delta?.content;
        if (typeof piece === "string") content += piece;
        if (chunk.choices?.[0]?.finish_reason) finishReason = chunk.choices[0].finish_reason;
        if (chunk.usage) usage = chunk.usage;
      } catch {
        // A keep-alive or comment line: nothing to add.
      }
    }
  }
  return { choices: [{ message: { content }, finish_reason: finishReason }], usage };
}

// A reasoning model's thinking comes out of max_tokens too, so each effort gets room for it on top of the answer.
// No effort sent leaves the model at its own default, which is about medium.
export const THINKING_TOKENS: Record<ReasoningEffort | "unset", number> = {
  none: 0,
  low: 2048,
  medium: 6144,
  high: 12288,
  unset: 6144,
};

// What each connection (base URL and model) answered 400 to, so later requests are sent the way it takes them.
const refused = new Set<string>();
const refusalKey = (settings: ProviderSettings, what: string) => `${settings.baseUrl}|${settings.model}|${what}`;

/** The connection's reasoning effort, unless its model turned that one down. */
export function effortFor(settings: ProviderSettings): ReasoningEffort | null {
  const effort = settings.reasoningEffort;
  return effort && !refused.has(refusalKey(settings, `effort:${effort}`)) ? effort : null;
}

/** The token limit and reasoning effort of a chat completions request. */
export function chatLimits(settings: ProviderSettings, answerTokens: number): Record<string, unknown> {
  const effort = effortFor(settings);
  const room = answerTokens + THINKING_TOKENS[effort ?? "unset"];
  return {
    // OpenAI's newer models take only max_completion_tokens; some local servers know only max_tokens.
    ...(refused.has(refusalKey(settings, "max_tokens")) ? { max_completion_tokens: room } : { max_tokens: room }),
    // Models differ in what they take: "none" stops qwen3 thinking, but gpt-oss ignores it and needs "low".
    ...(effort ? { reasoning_effort: effort } : {}),
  };
}

/** What a failed answer's JSON says: the provider's own message, and the setting it's about when it names one. */
function readProblem(body: string): { message?: string; param: string } {
  try {
    const json = JSON.parse(body) as { error?: unknown; message?: unknown } | null;
    const error = json?.error;
    const inner = error && typeof error === "object" ? (error as { message?: unknown; param?: unknown }) : null;
    const message = inner ? inner.message : (error ?? json?.message);
    return {
      ...(typeof message === "string" ? { message: message.trim() } : {}),
      param: typeof inner?.param === "string" ? inner.param : "",
    };
  } catch {
    // A proxy's HTML page, or plain text.
    return { param: "" };
  }
}

/** The provider's own words for what went wrong, short and without the key; empty when it gave none. */
export function providerWords(body: string, apiKey: string | null): string {
  const message = readProblem(body).message ?? "";
  return (apiKey ? message.replaceAll(apiKey, "[redacted]") : message).slice(0, 300);
}

/**
 * Reads a 400 for a setting of `sent` the model doesn't take and remembers it, so asking again leaves it out. Returns
 * its name, or null when the error names none: another bad request says nothing about what the connection takes.
 */
export function learnRefusal(settings: ProviderSettings, sent: Record<string, unknown>, body: string): string | null {
  // Not the whole body when it has a message: some servers repeat the request in it.
  const { message = body, param } = readProblem(body);
  const problem = `${param} ${message}`;
  if ("max_tokens" in sent && /max_completion_tokens/.test(problem) && /support|instead/i.test(problem)) {
    refused.add(refusalKey(settings, "max_tokens"));
    return "max_tokens";
  }
  if ("temperature" in sent && /\btemperature\b/i.test(problem)) {
    refused.add(refusalKey(settings, "temperature"));
    return "temperature";
  }
  // The Responses API is also sent reasoning items back, and an error about one of those isn't about the effort.
  const aboutEffort = "reasoning" in sent ? /^reasoning|effort/i : /reasoning/i;
  if (("reasoning_effort" in sent || "reasoning" in sent) && aboutEffort.test(problem)) {
    refused.add(refusalKey(settings, `effort:${settings.reasoningEffort}`));
    return "reasoning effort";
  }
  return null;
}

/** A failed answer as an admin should read it: the status and the provider's own words, without the key. */
export function httpError(status: number, body: string, apiKey: string | null): Error {
  const words = providerWords(body, apiKey);
  // OpenAI's own words for a wrong key repeat part of it. A key that's right but restricted is a 401 there too.
  if (status === 401 && !/scope|permission/i.test(words))
    return new Error("The AI provider rejected the API key (HTTP 401)");
  return new Error(`AI provider returned HTTP ${status}${words ? `: ${words}` : ""}`);
}

/** Throws the given message as the answer's problem, logging what an admin needs to tell why. */
export type Unusable = (message: string) => Error;

/** One question for a provider, of either kind. */
export type AskOptions<T> = {
  settings: ProviderSettings;
  content: ProviderContent;
  schemaName: string;
  schema: object;
  /** Room for the answer itself; room for thinking is added for the reasoning effort sent. */
  answerTokens: number;
  attempts?: number;
  log: Logger;
  /** What a missing answer is called in the error, e.g. "no classification". */
  noAnswer: string;
  /**
   * For long answers: the provider streams it, and the wait is for each piece rather than the whole. It gets
   * `firstChunkMs` to start (reading a long prompt on a CPU takes a while), then gives up only after `idleMs`
   * without a new piece, however long the answer takes in all. A timed-out stream isn't asked again: the abandoned
   * one would still be running ahead of it.
   */
  stream?: { firstChunkMs: number; idleMs: number };
  read: (json: unknown, unusable: Unusable, answer: Record<string, unknown>) => T;
};

/**
 * Asks a provider for one JSON answer in `schema`, retrying what a retry can fix, and hands the parsed object to
 * `read`, which returns what the feature needs or throws `unusable(...)` for an answer it can't use. Claude has its
 * own API (aiAnthropicClient.ts); every other provider takes the OpenAI-style one below.
 */
export async function askProvider<T>(options: AskOptions<T>): Promise<T> {
  if (options.settings.kind === "anthropic") return askClaude(options, (milliseconds) => retryDelay(milliseconds));
  const {
    settings,
    content,
    schemaName,
    schema,
    answerTokens,
    attempts = 3,
    log: requestLog,
    noAnswer,
    read,
  } = options;
  const { stream } = options;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const last = attempt === attempts - 1;
    const started = Date.now();
    const controller = new AbortController();
    // Streaming, the wait starts over with every piece; otherwise it's one wait for the whole answer.
    const waited = { timeoutMs: stream ? stream.firstChunkMs : settings.timeoutMs, stalled: false };
    let timeout = setTimeout(() => controller.abort(), waited.timeoutMs);
    const stillAnswering = () => {
      if (!stream) return;
      clearTimeout(timeout);
      waited.timeoutMs = stream.idleMs;
      waited.stalled = true;
      timeout = setTimeout(() => controller.abort(), stream.idleMs);
    };
    const sent = {
      model: settings.model,
      ...(refused.has(refusalKey(settings, "temperature")) ? {} : { temperature: 0 }),
      // A safety net against a model that loops, not a fit: a normal answer should never reach it. These tasks rarely
      // need much thought, and a reasoning model spends the same tokens on it before answering.
      ...chatLimits(settings, answerTokens),
      ...(stream ? { stream: true, stream_options: { include_usage: true } } : {}),
      response_format: { type: "json_schema", json_schema: { name: schemaName, strict: true, schema } },
      messages: [{ role: "user", content }],
    };
    try {
      const response = await fetch(chatUrl(settings.baseUrl!), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(settings.apiKey ? { authorization: `Bearer ${settings.apiKey}` } : {}),
        },
        signal: controller.signal,
        body: JSON.stringify(sent),
      });
      if (!response.ok) {
        const problem = await response.text();
        // Asked again without what the model doesn't take, which doesn't count as an attempt.
        const left = response.status === 400 ? learnRefusal(settings, sent, problem) : null;
        if (left) {
          requestLog.warn("provider turned a setting down, asking again without it", {
            setting: left,
            provider: providerWords(problem, settings.apiKey),
          });
          attempt--;
          continue;
        }
        const retryable = response.status === 429 || response.status >= 500;
        if (!retryable || last) throw httpError(response.status, problem, settings.apiKey);
        const retryAfterHeader = response.headers.get("retry-after");
        const retryAfter = retryAfterHeader === null ? Number.NaN : Number(retryAfterHeader);
        const delay =
          Number.isFinite(retryAfter) && retryAfter > 0
            ? Math.min(30000, retryAfter * 1000)
            : attempt === 0
              ? 1000
              : 3000;
        requestLog.warn("provider request failed, retrying", {
          status: response.status,
          attempt: attempt + 1,
          attempts,
          delay_ms: delay,
        });
        await retryDelay(delay);
        continue;
      }
      // A provider that ignores `stream` answers in one piece, which reads the usual way.
      const body: ChatBody = (response.headers.get("content-type") ?? "").includes("text/event-stream")
        ? await readStream(response, stillAnswering)
        : ((await response.json()) as ChatBody);
      const raw = body.choices?.[0]?.message?.content;
      // What an admin needs to tell a cut-off answer (a reasoning model spending the token budget) from a bad one.
      const answer = {
        ms: Date.now() - started,
        finish_reason: body.choices?.[0]?.finish_reason,
        completion_tokens: body.usage?.completion_tokens,
        reasoning_tokens: body.usage?.completion_tokens_details?.reasoning_tokens,
        answer_chars: typeof raw === "string" ? raw.length : undefined,
      };
      const unusable: Unusable = (message) => {
        requestLog.warn("provider answer unusable", {
          problem: message,
          ...answer,
          answer_end: typeof raw === "string" ? raw.slice(-120) : undefined,
        });
        return new Error(message);
      };
      if (typeof raw !== "string") throw unusable(`AI provider returned ${noAnswer}`);
      const json = parseAnswerJson(raw);
      if (json === undefined) {
        // JSON.parse only says where it stopped, which tells an admin nothing about the provider.
        if (body.choices?.[0]?.finish_reason === "length")
          throw unusable("AI provider cut the answer off at its token limit");
        throw unusable("AI provider returned an answer that is not valid JSON");
      }
      return read(json, unusable, answer);
    } catch (error) {
      const timedOut = error instanceof Error && error.name === "AbortError";
      const retryable = error instanceof TypeError || (timedOut && !stream);
      if (!retryable || last) throw noSecretError(readableNetworkError(error, waited));
      requestLog.warn("provider unreachable, retrying", {
        error: noSecretError(readableNetworkError(error, waited)),
        attempt: attempt + 1,
        attempts,
      });
      await retryDelay(attempt === 0 ? 1000 : 3000);
    } finally {
      clearTimeout(timeout);
    }
  }
  throw new Error("AI provider request failed");
}
