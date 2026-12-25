import { toolCall } from "./aiAnswerJson";
import { effortFor, providerWords } from "./aiProviderClient";
import type { ChatImage, ChatTurn, ToolApi, ToolChatRequest } from "./aiToolChat";

// OpenAI's Responses API, for tool conversations (aiToolChat.ts). Its reasoning models take tools over chat
// completions only without reasoning, or not at all; here they think between tool calls and keep those thoughts.

// Not streamed, so a turn's thinking all falls in one wait.
const MIN_TURN_MS = 290_000;

type Item = Record<string, unknown> & { type?: unknown };

/** Whether a base URL is OpenAI's own, regional ones included, where every model offers the Responses API. */
export function wantsResponses(baseUrl: string): boolean {
  try {
    return /(^|\.)api\.openai\.com$/.test(new URL(baseUrl).hostname);
  } catch {
    return false;
  }
}

const imagePart = (image: ChatImage) => ({
  type: "input_image",
  image_url: `data:${image.mimeType};base64,${image.data}`,
});

/** An answer's items to send back, its encrypted reasoning included. Nothing is stored at the provider, so reasoning
 *  that came without its content can't be found again: it's left out, with the ids that would tie the rest to it. */
function replayed(items: Item[]): Item[] {
  const lost = items.some((item) => item.type === "reasoning" && !item.encrypted_content);
  if (!lost) return items;
  return items.filter((item) => item.type !== "reasoning").map(({ id: _id, ...item }) => item);
}

function inputItems(request: ToolChatRequest, withImages: boolean): Item[] {
  return request.messages.flatMap((message): Item[] => {
    if (message.role === "user")
      return [
        {
          role: "user",
          content: message.images?.length
            ? [...message.images.map(imagePart), { type: "input_text", text: message.text }]
            : message.text,
        },
      ];
    if (message.role === "assistant") {
      if (Array.isArray(message.raw)) return replayed(message.raw as Item[]);
      return [
        ...(message.text ? [{ role: "assistant", content: message.text }] : []),
        ...message.calls.map((call) => ({
          type: "function_call",
          call_id: call.id,
          name: call.name,
          arguments: JSON.stringify(call.args),
        })),
      ];
    }
    return message.results.map((result) => ({
      type: "function_call_output",
      call_id: result.id,
      output:
        withImages && result.images.length
          ? [{ type: "input_text", text: result.text }, ...result.images.map(imagePart)]
          : result.text,
    }));
  });
}

type ResponsesAnswer = {
  status?: unknown;
  error?: { message?: unknown } | null;
  incomplete_details?: { reason?: unknown } | null;
  output?: Item[];
  usage?: {
    input_tokens?: unknown;
    output_tokens?: unknown;
    input_tokens_details?: { cached_tokens?: unknown };
    output_tokens_details?: { reasoning_tokens?: unknown };
  };
};

function readTurn(answer: ResponsesAnswer, apiKey: string | null): ChatTurn {
  if (answer.status === "failed") {
    const words = providerWords(JSON.stringify({ error: answer.error }), apiKey);
    throw new Error(`The AI provider failed${words ? `: ${words}` : ""}`);
  }
  const output = Array.isArray(answer.output) ? answer.output : [];
  const parts = output.flatMap((item) =>
    item.type === "message" && Array.isArray(item.content)
      ? (item.content as { type?: unknown; text?: unknown; refusal?: unknown }[])
      : [],
  );
  const text = parts
    .flatMap((part) => (part.type === "output_text" && typeof part.text === "string" ? [part.text.trim()] : []))
    .filter(Boolean)
    .join("\n\n");
  const refusal = parts.find((part) => part.type === "refusal");
  if (refusal || answer.incomplete_details?.reason === "content_filter")
    return {
      text: typeof refusal?.refusal === "string" && refusal.refusal ? refusal.refusal : "The AI declined to answer",
      calls: [],
      raw: output,
      ended: "refusal",
    };
  // A tool call cut off at the token limit is only half there: none is run.
  if (answer.status === "incomplete") return { text, calls: [], raw: output, ended: "limit" };
  const calls = output.flatMap((item) =>
    item.type === "function_call" && typeof item.name === "string" && typeof item.call_id === "string"
      ? [toolCall(item.call_id, item.name, item.arguments)]
      : [],
  );
  return { text, calls, raw: output, ended: calls.length ? "tools" : "answer" };
}

export const responsesApi: ToolApi = {
  url: (baseUrl) => `${baseUrl.replace(/\/+$/, "")}/responses`,
  minTurnMs: MIN_TURN_MS,
  body: (settings, request, withImages) => {
    const effort = effortFor(settings);
    // No max_output_tokens: thinking counts towards it, models differ in the most they take, and the turn's time
    // limit already stops one that loops.
    return {
      model: settings.model,
      instructions: request.system,
      input: inputItems(request, withImages),
      tools: request.tools.map((tool) => ({
        type: "function",
        name: tool.name,
        description: tool.description,
        parameters: tool.schema,
        // Left out, OpenAI tries to make the schema strict, which turns optional arguments into required ones.
        strict: false,
      })),
      tool_choice: "auto",
      ...(effort ? { reasoning: { effort } } : {}),
      // The design stays out of OpenAI's stored responses; reasoning comes back encrypted, to be sent along again.
      store: false,
    };
  },
  read: (body, settings, log) => {
    const answer = body as ResponsesAnswer;
    log.debug("turn answered", {
      input_tokens: answer.usage?.input_tokens,
      cached_tokens: answer.usage?.input_tokens_details?.cached_tokens,
      output_tokens: answer.usage?.output_tokens,
      reasoning_tokens: answer.usage?.output_tokens_details?.reasoning_tokens,
    });
    return readTurn(answer, settings.apiKey);
  },
};
