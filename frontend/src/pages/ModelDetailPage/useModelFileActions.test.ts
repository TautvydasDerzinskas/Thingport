import i18next from "i18next";
import { describe, expect, it, vi } from "vitest";
import { printsApi, type AddedFileResult, type Print } from "../../api/prints";
import en from "../../i18n/locales/en.json";
import { addedToastText, modelAfter } from "./useModelFileActions";

const i18n = i18next.createInstance();
await i18n.init({ lng: "en", defaultNS: "models", resources: { en: { models: en.models } } });
const t = (key: string, options?: Record<string, unknown>) => i18n.t(key, options);

const ok = (filename: string, kind: "plate" | "supporting" | "prepared"): AddedFileResult => ({
  name: filename,
  ok: true,
  id: `id-${filename}`,
  filename,
  kind,
});
const refused = (name: string, error: string): AddedFileResult => ({ name, ok: false, status: 400, error });

describe("the toast after files are added", () => {
  it("says where one file went, with Undo only for one that became a plate", () => {
    expect(addedToastText([ok("guide.pdf", "supporting")], t)).toEqual({
      message: "Added guide.pdf to supporting files",
      severity: "success",
      undoPlate: null,
    });
    expect(addedToastText([ok("lid.stl", "plate")], t)).toEqual({
      message: "lid.stl went to model files: it makes a plate",
      severity: "success",
      undoPlate: { id: "id-lid.stl", name: "lid.stl" },
    });
    expect(addedToastText([ok("job.gcode", "prepared")], t).message).toBe("job.gcode is now the prepared print");
  });

  it("counts several, and how many became plates", () => {
    expect(addedToastText([ok("a.pdf", "supporting"), ok("b.txt", "supporting")], t).message).toBe("Files added: 2");
    const mixed = addedToastText([ok("a.stl", "plate"), ok("b.txt", "supporting"), ok("c.3mf", "plate")], t);
    expect(mixed).toEqual({
      message: "Files added: 3, 2 of them to model files",
      severity: "success",
      undoPlate: null,
    });
  });

  it("names what wasn't added, as a warning beside what was and an error alone", () => {
    expect(addedToastText([ok("a.pdf", "supporting"), refused("b.exe", "Too large")], t)).toEqual({
      message: "Added a.pdf to supporting files. b.exe wasn't added: Too large",
      severity: "warning",
      undoPlate: null,
    });
    expect(addedToastText([refused("a.zip", "No"), refused("b.zip", "No")], t)).toEqual({
      message: "Not added (2): a.zip, b.zip",
      severity: "error",
      undoPlate: null,
    });
  });
});

describe("the model after a saved change", () => {
  it("is the one the answer carries, or read again when the answer couldn't carry it", async () => {
    const answered = { id: "p1", title: "Answered" } as Print;
    const reread = { id: "p1", title: "Read again" } as Print;
    const get = vi.spyOn(printsApi, "get").mockResolvedValue(reread);
    try {
      expect(await modelAfter("p1", { print: answered })).toBe(answered);
      expect(get).not.toHaveBeenCalled();
      expect(await modelAfter("p1", {})).toBe(reread);
      expect(get).toHaveBeenCalledWith("p1");
    } finally {
      get.mockRestore();
    }
  });
});
