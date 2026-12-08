import { beforeEach, describe, expect, it, vi } from "vitest";

const send = vi.hoisted(() => vi.fn());
const request = vi.hoisted(() => vi.fn<(type: string) => Promise<unknown>>());
const providerCredentialRequest = vi.hoisted(() => vi.fn<() => Promise<Response>>());
vi.mock("../../shared/messages", () => ({ send, request }));
vi.mock("../../shared/providerCredentialRequest", () => ({ providerCredentialRequest }));
vi.mock("../../content/runtime", () => ({ sleep: async () => undefined }));

const { syncPrintables } = await import("./content");

describe("a Printables visit", () => {
  beforeEach(() => {
    send.mockReset();
    request.mockReset();
    providerCredentialRequest
      .mockReset()
      .mockImplementation(async () => new Response(JSON.stringify({ data: { me: { id: "7", handle: "maker" } } })));
  });

  it("sends the sign-in on once Printables takes it, as a model's files need it", async () => {
    // Signed in, and no push of the lists due.
    request.mockImplementation(async (type) => (type === "GET_PRINTABLES_TOKEN" ? "token" : null));
    await syncPrintables();
    expect(send).toHaveBeenCalledWith("SYNC_PROVIDER_SESSION", { provider: "printables" });
  });

  it("sends nothing while signed out, nor a token Printables doesn't take", async () => {
    request.mockResolvedValue(null);
    await syncPrintables();
    expect(send).not.toHaveBeenCalled();

    request.mockImplementation(async (type) => (type === "GET_PRINTABLES_TOKEN" ? "stale" : null));
    providerCredentialRequest.mockImplementation(async () => new Response("Token is invalid", { status: 401 }));
    await syncPrintables();
    expect(send).not.toHaveBeenCalled();
  });
});
