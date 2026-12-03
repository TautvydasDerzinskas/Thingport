import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ProviderState } from "../api/providers";

vi.mock("../api/providers", () => ({ providersApi: { list: vi.fn<() => Promise<ProviderState[]>>() } }));

const { providersApi } = await import("../api/providers");
const { refreshProviders, useProviders } = await import("./useProviders");

const state = (account: string): ProviderState[] => [
  { id: "thingiverse", enabled: true, slots: { publish: { status: "connected", account } } },
];

function Shown() {
  return <>{JSON.stringify(useProviders())}</>;
}

describe("refreshProviders", () => {
  it("keeps the newest ask's answer when an older one comes in after it", async () => {
    let answerOlder: (providers: ProviderState[]) => void = () => undefined;
    vi.mocked(providersApi.list)
      .mockImplementationOnce(() => new Promise((resolve) => (answerOlder = resolve)))
      .mockImplementationOnce(async () => state("newer"));
    const older = refreshProviders();
    await refreshProviders();
    answerOlder(state("older"));
    await older;
    expect(renderToStaticMarkup(<Shown />)).toContain("newer");
  });
});
