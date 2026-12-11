import { describe, expect, it, vi } from "vitest";
import path from "node:path";

// MakerOnline's own resolution is beside the point here: this is about which of the files Grab signed reach the
// model, and what each one reaches it as.
// The model's files as its page lists them, for the extras the import keeps or lists as not come.
const page = vi.hoisted(() => ({ modelFiles: [] as { key: string; name: string }[] }));
vi.mock("../src/providers/makeronline/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/providers/makeronline/api")>()),
  resolveMakeronlineModel: async () => ({
    meta: { title: "Cable box" },
    galleryImages: [],
    profiles: [{ id: "77", title: "0.4 nozzle" }],
    modelFiles: page.modelFiles,
  }),
}));

import { makeronlineImport } from "../src/providers/makeronline";
import { MULTI_FILE_PLATE_EXTS } from "../src/services/importService";
import { PARAMETRIC_SOURCE_EXTS } from "../src/config";
import type { ImportResult, PipelineKit } from "../src/providers/types";
import type { NewPlateInput } from "../src/services/printCreation";
import { kindOfStored } from "../src/files/kinds";

const SOURCE = { provider: "makeronline", externalId: "38684" };
const extOf = (name: string) => path.extname(name).toLowerCase();

/**
 * A kit that unpacks each signed link into the names given, and records what it was asked to make a print of
 * instead of making one. The two predicates are the pipeline's own, so a file counts here as it would there.
 */
/** `filesMissing`: whether the print's own files are gone, which turns a re-import into a repair of them. */
function stubKit(unpacked: Record<string, string[]>, { filesMissing = false } = {}) {
  const createPrint = vi.fn<PipelineKit["createPrint"]>(async () => ({}) as ImportResult);
  const addProfiles = vi.fn<PipelineKit["addProfiles"]>(async () => ({}) as ImportResult);
  const replaceFiles = vi.fn<PipelineKit["replaceFiles"]>(async () => ({}) as ImportResult);
  const offerFiles = vi.fn<PipelineKit["offerFiles"]>();
  const restoreSiteFiles = vi.fn<PipelineKit["restoreSiteFiles"]>(async () => undefined);
  const downloadSignedFile = async (
    file: { url: string; name: string },
    _isFileHost?: unknown,
    _blocked?: unknown,
    options?: { profile?: boolean },
  ): Promise<NewPlateInput[]> => {
    const names = unpacked[file.name] ?? [];
    // As the kit reads a profile's zip (siteZipFiles): its first plate, a G-code one too, and the scripts beside it.
    const plate = names.find((name) => ["mesh", "laser", "sliced"].includes(kindOfStored(name)));
    const kept = !options?.profile
      ? names
      : plate
        ? [plate, ...names.filter((name) => kindOfStored(name) === "script")]
        : [];
    return kept.map((filename) => ({ filename, tempFilePath: `/tmp/absent-${filename}` }));
  };
  const kit = {
    downloadSignedFile,
    // Each listed file as the kit takes the design's: its zips unpacked.
    downloadListedFiles: async (files: { url: string; name: string }[]) =>
      (await Promise.all(files.map((file) => downloadSignedFile(file)))).flat(),
    isModelFile: (name: string) => MULTI_FILE_PLATE_EXTS.has(extOf(name)),
    isImportableFile: (name: string) =>
      MULTI_FILE_PLATE_EXTS.has(extOf(name)) || PARAMETRIC_SOURCE_EXTS.has(extOf(name)),
    createPrint,
    addProfiles,
    replaceFiles,
    offerFiles,
    restoreSiteFiles,
    filesMissing: async () => filesMissing,
    profileDetails: () => ({ titles: {}, covers: {} }),
  } as unknown as PipelineKit;
  return { kit, createPrint, addProfiles, replaceFiles, offerFiles, restoreSiteFiles };
}

const signed = (files: { name: string; profile_id: string | null; extra?: boolean }[]) => ({
  url: "https://www.makeronline.com/en/model/38684",
  resolved_files: files.map((file) => ({ url: `https://www.makeronline.com/dl/${file.name}`, ...file })),
});

/** The files the import would have made the print of, in order, each with the profile it is tagged with. */
async function downloadedBy(
  unpacked: Record<string, string[]>,
  files: { name: string; profile_id: string | null }[],
): Promise<[string, string | null][]> {
  const { kit, createPrint } = stubKit(unpacked);
  await makeronlineImport.importModel("user-1", SOURCE, signed(files) as never, kit);
  return createPrint.mock.calls[0][4].map((input) => [input.filename, input.sourceInstanceId ?? null]);
}

describe("MakerOnline's signed files", () => {
  it("keeps a generator script a profile's zip came with, as the model's rather than the profile's", async () => {
    // The script describes the model, not this one printer's slicing of it, and the pipeline keeps an untagged
    // script as a supporting file -- tagged, addProfiles would make a plate of it instead.
    const downloaded = await downloadedBy({ "profile-77.zip": ["cable-box.3mf", "cable-box.scad"] }, [
      { name: "profile-77.zip", profile_id: "77" },
    ]);

    expect(downloaded).toEqual([
      ["cable-box.3mf", "77"],
      ["cable-box.scad", null],
    ]);
  });

  it("imports a profile of a G-code alone, tagged with it", async () => {
    // K3: a profile's sliced file is its plate, where it has no other.
    const downloaded = await downloadedBy({ "profile-77.gcode": ["cable-box.gcode"] }, [
      { name: "profile-77.gcode", profile_id: "77" },
    ]);

    expect(downloaded).toEqual([["cable-box.gcode", "77"]]);
  });

  it("still drops everything else a profile's zip came with", async () => {
    const downloaded = await downloadedBy({ "profile-77.zip": ["cable-box.3mf", "readme.txt", "cover.png"] }, [
      { name: "profile-77.zip", profile_id: "77" },
    ]);

    expect(downloaded).toEqual([["cable-box.3mf", "77"]]);
  });

  it("takes one plate from a profile, however many model files its zip held", async () => {
    // A profile is one printer's 3MF; a second would come in as another plate of the same profile.
    const downloaded = await downloadedBy({ "profile-77.zip": ["cable-box.3mf", "lid.3mf", "cable-box.scad"] }, [
      { name: "profile-77.zip", profile_id: "77" },
    ]);

    expect(downloaded).toEqual([
      ["cable-box.3mf", "77"],
      ["cable-box.scad", null],
    ]);
  });

  it("imports a design of a CAD file alone, for the model to stand on", async () => {
    // D4-A: the kit brings a CAD file a design has no mesh beside as the model's own (downloadListedFiles).
    const downloaded = await downloadedBy({ "cable-box.step": ["cable-box.step"] }, [
      { name: "cable-box.step", profile_id: null },
    ]);

    expect(downloaded).toEqual([["cable-box.step", null]]);
  });

  it("leaves a model's own files untagged, scripts among them", async () => {
    const downloaded = await downloadedBy({ "files.zip": ["cable-box.stl", "cable-box.scad"] }, [
      { name: "files.zip", profile_id: null },
    ]);

    expect(downloaded).toEqual([
      ["cable-box.stl", null],
      ["cable-box.scad", null],
    ]);
  });

  it("hands a re-import's script to the pipeline untagged, so it isn't taken for a plate", async () => {
    // addProfiles makes a plate of every input it is tagged for; the script has to arrive as the model's, and
    // the pipeline keeps it beside the model as a supporting file instead.
    const { kit, addProfiles } = stubKit({ "profile-78.zip": ["cable-box-draft.3mf", "cable-box.scad"] });
    const existing = {
      print: { id: "print-1", userId: "user-1", sourceExternalId: SOURCE.externalId },
      plates: [{ sourceInstanceId: "77" }],
    };

    await makeronlineImport.addToExisting(
      existing as never,
      signed([{ name: "profile-78.zip", profile_id: "78" }]) as never,
      kit,
    );

    expect(addProfiles.mock.calls[0][1].map((input) => [input.filename, input.sourceInstanceId ?? null])).toEqual([
      ["cable-box-draft.3mf", "78"],
      ["cable-box.scad", null],
    ]);
  });

  it("replaces the files of a model that has lost them, profile or not", async () => {
    // The repair (services/modelRepairService.ts): the print still lists a plate, but its file is gone, so every
    // file Grab brought comes in and takes its place rather than being skipped as a profile already there.
    const { kit, replaceFiles, addProfiles } = stubKit(
      { "files.zip": ["cable-box.stl"], "profile-77.zip": ["cable-box.3mf"] },
      { filesMissing: true },
    );
    const existing = {
      print: { id: "print-1", userId: "user-1", sourceExternalId: SOURCE.externalId },
      plates: [{ sourceInstanceId: "77" }],
    };

    await makeronlineImport.addToExisting(
      existing as never,
      signed([
        { name: "files.zip", profile_id: null },
        { name: "profile-77.zip", profile_id: "77" },
      ]) as never,
      kit,
    );

    expect(addProfiles).not.toHaveBeenCalled();
    expect(replaceFiles.mock.calls[0][1].map((input) => input.filename)).toEqual(["cable-box.stl", "cable-box.3mf"]);
  });

  it("keeps the script a profile brought even when the model's own files bring none", async () => {
    const downloaded = await downloadedBy(
      {
        "profile-77.zip": ["cable-box.3mf", "cable-box.scad"],
        "profile-78.zip": ["cable-box-draft.3mf", "cable-box.scad"],
      },
      [
        { name: "profile-77.zip", profile_id: "77" },
        { name: "profile-78.zip", profile_id: "78" },
      ],
    );

    // Both profiles' plates, and the script once for each profile that carried it: identical copies under one
    // name, which keepGeneratorScripts stores the first of and skips the rest.
    expect(downloaded).toEqual([
      ["cable-box.3mf", "77"],
      ["cable-box.scad", null],
      ["cable-box-draft.3mf", "78"],
      ["cable-box.scad", null],
    ]);
  });
});

describe("MakerOnline's extras (Q11)", () => {
  const listing = (...names: string[]) => names.map((name, index) => ({ key: `k${index}`, name }));
  const existing = {
    print: { id: "print-1", userId: "user-1", sourceExternalId: SOURCE.externalId },
    plates: [{ sourceInstanceId: "77" }],
  };

  it("offers the extras Grab signed to the import's session, never as the model's files", async () => {
    page.modelFiles = listing("cable-box.stl", "guide.pdf", "cable-box.scad");
    const { kit, createPrint, offerFiles } = stubKit({
      "profile-77.3mf": ["cable-box.3mf"],
      "guide.pdf": ["guide.pdf"],
    });

    await makeronlineImport.importModel(
      "user-1",
      SOURCE,
      signed([
        { name: "profile-77.3mf", profile_id: "77" },
        { name: "guide.pdf", profile_id: null, extra: true },
      ]) as never,
      kit,
    );

    expect(createPrint.mock.calls[0][4].map((input) => input.filename)).toEqual(["cable-box.3mf"]);
    // With a profile every file of the model but its script is an extra: what Grab didn't sign is listed as not come.
    const offered = offerFiles.mock.calls[0][0];
    expect(offered.map((file) => [file.name, typeof file.url === "string" ? file.url : "unsigned"])).toEqual([
      ["guide.pdf", "https://www.makeronline.com/dl/guide.pdf"],
      ["cable-box.stl", "unsigned"],
    ]);
    const unsigned = offered[1].url as Exclude<(typeof offered)[number]["url"], string>;
    expect(await unsigned([offered[1]], { signal: new AbortController().signal })).toEqual(new Map());
  });

  it("offers two extras of one name both, in order, for the session to keep the first and list the other", async () => {
    page.modelFiles = listing("guide.pdf", "guide.pdf");
    const { kit, offerFiles } = stubKit({ "profile-77.3mf": ["cable-box.3mf"] });
    const twice = [
      { name: "guide.pdf", profile_id: null, extra: true, url: "https://www.makeronline.com/dl/a/guide.pdf" },
      { name: "guide.pdf", profile_id: null, extra: true, url: "https://www.makeronline.com/dl/b/guide.pdf" },
    ];

    await makeronlineImport.importModel(
      "user-1",
      SOURCE,
      signed([{ name: "profile-77.3mf", profile_id: "77" }, ...twice] as never) as never,
      kit,
    );

    expect(offerFiles.mock.calls[0][0]).toEqual([
      { name: "guide.pdf", url: "https://www.makeronline.com/dl/a/guide.pdf" },
      { name: "guide.pdf", url: "https://www.makeronline.com/dl/b/guide.pdf" },
    ]);
  });

  it("leaves a model's own files to the kit, as an older Grab signs every one of them", async () => {
    page.modelFiles = listing("cable-box.stl", "guide.pdf");
    const { kit, createPrint, offerFiles } = stubKit({ "cable-box.stl": ["cable-box.stl"] });

    await makeronlineImport.importModel(
      "user-1",
      SOURCE,
      signed([
        { name: "cable-box.stl", profile_id: null },
        { name: "guide.pdf", profile_id: null },
      ]) as never,
      kit,
    );

    // The guide came unmarked, so the kit offers it as it does a design's other listed files (downloadListedFiles).
    expect(createPrint.mock.calls[0][4].map((input) => input.filename)).toEqual(["cable-box.stl"]);
    expect(offerFiles.mock.calls[0][0]).toEqual([]);
  });

  it("puts the extras of a model in the library back into their entries, adding no plate, as no import", async () => {
    page.modelFiles = listing("guide.pdf");
    const { kit, addProfiles, replaceFiles, restoreSiteFiles } = stubKit({ "profile-77.3mf": ["cable-box.3mf"] });

    const result = await makeronlineImport.addToExisting(
      existing as never,
      signed([
        { name: "profile-77.3mf", profile_id: "77" },
        { name: "guide.pdf", profile_id: null, extra: true },
      ]) as never,
      kit,
    );

    expect(restoreSiteFiles).toHaveBeenCalledWith(existing, [
      { name: "guide.pdf", url: "https://www.makeronline.com/dl/guide.pdf" },
    ]);
    expect(addProfiles).not.toHaveBeenCalled();
    expect(replaceFiles).not.toHaveBeenCalled();
    // A restore of the model's files: no new model, nor a profile added to it.
    expect(result.alreadyImported).toBe(true);
  });

  it("restores the extras after the plates of a model whose files are all gone", async () => {
    page.modelFiles = listing("guide.pdf");
    const { kit, replaceFiles, restoreSiteFiles } = stubKit(
      { "profile-77.3mf": ["cable-box.3mf"] },
      { filesMissing: true },
    );
    const order: string[] = [];
    replaceFiles.mockImplementation(async () => (order.push("plates"), {}) as ImportResult);
    restoreSiteFiles.mockImplementation(async () => void order.push("extras"));

    await makeronlineImport.addToExisting(
      existing as never,
      signed([
        { name: "profile-77.3mf", profile_id: "77" },
        { name: "guide.pdf", profile_id: null, extra: true },
      ]) as never,
      kit,
    );

    expect(replaceFiles.mock.calls[0][1].map((input) => input.filename)).toEqual(["cable-box.3mf"]);
    expect(order).toEqual(["plates", "extras"]);
  });

  it("puts back a gone file of the model's own an older Grab signs, a G-code kept beside its mesh", async () => {
    page.modelFiles = listing("cable-box.stl", "cable-box.gcode");
    const { kit, restoreSiteFiles } = stubKit({});

    await makeronlineImport.addToExisting(
      { ...existing, plates: [{ sourceInstanceId: null }] } as never,
      signed([
        { name: "cable-box.stl", profile_id: null },
        { name: "cable-box.gcode", profile_id: null },
      ]) as never,
      kit,
    );

    // Only those of them that are gone come back (siteFilesRestore.ts's session asks for no other).
    expect(restoreSiteFiles.mock.calls[0][1].map((file) => file.name)).toEqual(["cable-box.stl", "cable-box.gcode"]);
  });

  it("takes no extra from a link off MakerOnline's hosts: it's listed as not come, and restores nothing", async () => {
    page.modelFiles = listing("guide.pdf");
    const elsewhere = { url: "https://evil.example.com/guide.pdf", name: "guide.pdf", profile_id: null, extra: true };
    const { kit, offerFiles, restoreSiteFiles } = stubKit({ "profile-77.3mf": ["cable-box.3mf"] });
    const body = {
      url: "https://www.makeronline.com/en/model/38684",
      resolved_files: [
        { url: "https://www.makeronline.com/dl/profile-77.3mf", name: "profile-77.3mf", profile_id: "77" },
        elsewhere,
      ],
    };

    await makeronlineImport.importModel("user-1", SOURCE, body as never, kit);
    const [offered] = offerFiles.mock.calls[0][0];
    expect([offered.name, typeof offered.url]).toEqual(["guide.pdf", "function"]);

    await makeronlineImport.addToExisting(existing as never, body as never, kit);
    expect(restoreSiteFiles).not.toHaveBeenCalled();
  });
});
