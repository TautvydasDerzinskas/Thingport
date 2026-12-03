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
  it("asks one at a time, shows each answer, and asks once more for what was asked meanwhile", async () => {
    let answerFirst: (providers: ProviderState[]) => void = () => undefined;
    vi.mocked(providersApi.list)
      .mockImplementationOnce(() => new Promise((resolve) => (answerFirst = resolve)))
      .mockImplementationOnce(async () => state("second"));
    const first = refreshProviders();
    const second = refreshProviders();
    const third = refreshProviders();
    expect(providersApi.list).toHaveBeenCalledTimes(1);

    // A slow answer is still shown.
    answerFirst(state("first"));
    await first;
    expect(renderToStaticMarkup(<Shown />)).toContain("first");

    await Promise.all([second, third]);
    expect(providersApi.list).toHaveBeenCalledTimes(2);
    expect(renderToStaticMarkup(<Shown />)).toContain("second");
  });
});
