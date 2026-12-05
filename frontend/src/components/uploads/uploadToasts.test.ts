import i18next from "i18next";
import { describe, expect, it } from "vitest";
import en from "../../i18n/locales/en.json";
import type { Print } from "../../api/prints";
import { uploadToasts } from "./uploadToasts";

const i18n = i18next.createInstance();
await i18n.init({ lng: "en", defaultNS: "app", resources: { en: { app: en.app } } });
const print = { id: "p1", name: "Frog", title: "" } as Print;

describe("the toasts an upload ends with", () => {
  it("names what came in, then in one toast what wasn't added, then what failed", () => {
    const toasts = uploadToasts({ uploaded: 1, prints: [print], refused: ["Guide.pdf"], failed: ["b.stl"] }, i18n.t);
    expect(toasts.map((toast) => [toast.message, toast.severity])).toEqual([
      ['Uploaded "Frog"', undefined],
      ["Guide.pdf wasn't added: it needs a model to go with", "warning"],
      ["Failed to upload: b.stl", "error"],
    ]);
  });

  it("names every file that wasn't added together", () => {
    const [toast] = uploadToasts({ uploaded: 0, prints: [], refused: ["a.png", "b.pdf"], failed: [] }, i18n.t);
    expect(toast.message).toBe("a.png, b.pdf weren't added: they need a model to go with");
  });
});
