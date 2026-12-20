import { afterEach, describe, expect, it, vi } from "vitest";

// The download a Grab import hands over is on a host the import checks is public; no lookup leaves the test.
vi.mock("node:dns/promises", () => ({
  default: {
    resolve4: async () => ["93.184.216.34"],
    resolve6: async () => {
      throw new Error("no AAAA");
    },
  },
}));

import { makerworldMetaFromDesign } from "../src/providers/makerworld/pageData";
import {
  resolveMakerworldSiteFilesUrl,
  resolveMakerworldSourcesUrl,
  resolveMakerworldViaCloudApi,
} from "../src/providers/makerworld/api";
import {
  makerworldCaptchaCooloffActive,
  noteCaptchaChallenge,
  resetCaptchaCooloffForTest,
} from "../src/providers/makerworld/captcha";
import { openImportResponse } from "../src/services/importService";

// The shapes here are MakerWorld's own, taken from design-service answers: 831106 (a Parametric Model Maker
// keychain whose source is shared), 3082544 (five protected sources) and an ordinary model with no .scad.

const designWith = (modelFiles: unknown[], rest: Record<string, unknown> = {}) => ({
  title: "Example",
  designExtension: { model_files: modelFiles },
  ...rest,
});

const scadFile = (modelName: string, isProtected: boolean) => ({
  modelName,
  modelType: "scad",
  modelUrl: "",
  scadStatus: 2,
  protected: isProtected,
});

describe("makerworldMetaFromDesign: generator scripts", () => {
  it("reads a shared source and says it isn't withheld", () => {
    const meta = makerworldMetaFromDesign(
      designWith([scadFile("keychain_customizable.scad", false)], { categoryByMakerLab: "Parametric Model Maker" }),
    );

    expect(meta.parametricSource).toEqual({ filenames: ["keychain_customizable.scad"], withheld: false });
  });

  it("marks a design whose every source is protected as withheld", () => {
    const meta = makerworldMetaFromDesign(
      designWith([
        scadFile("ElectronicsPanelGenerator.scad", true),
        scadFile("ElectronicsPanelGenerator V2.scad", true),
      ]),
    );

    expect(meta.parametricSource).toEqual({
      filenames: ["ElectronicsPanelGenerator.scad", "ElectronicsPanelGenerator V2.scad"],
      withheld: true,
    });
  });

  it("is not withheld while one source is still shared, since the zip will carry that one", () => {
    const meta = makerworldMetaFromDesign(designWith([scadFile("open.scad", false), scadFile("closed.scad", true)]));

    expect(meta.parametricSource?.withheld).toBe(false);
  });

  it("goes by the files, not by categoryByMakerLab, which plenty of such designs leave empty", () => {
    const meta = makerworldMetaFromDesign(
      designWith([scadFile("BeamGenerator.scad", false)], {
        categoryByMakerLab: "",
      }),
    );

    expect(meta.parametricSource?.filenames).toEqual(["BeamGenerator.scad"]);
  });

  it("recognises a source the file list doesn't type, by its extension", () => {
    const meta = makerworldMetaFromDesign(
      designWith([{ modelName: "generator.scad", modelType: "", protected: false }]),
    );

    expect(meta.parametricSource?.filenames).toEqual(["generator.scad"]);
  });

  // 47599's shape: the creator filed the scripts under a folder, which the list gives as an entry of its own.
  it("finds the sources kept in one of the design's folders", () => {
    const meta = makerworldMetaFromDesign(
      designWith([
        { modelName: "", modelType: "", isDir: true, dirName: "Raw 3mf export as Zip Files", children: [] },
        {
          modelName: "",
          modelType: "",
          isDir: true,
          dirName: "SCAD File for the Parametric Model Maker",
          children: [scadFile("Parametric Model Maker.scad", false), scadFile("Parametric Baseplates.scad", false)],
        },
      ]),
    );

    expect(meta.parametricSource).toEqual({
      filenames: ["Parametric Model Maker.scad", "Parametric Baseplates.scad"],
      withheld: false,
    });
  });

  it("leaves an ordinary model without one", () => {
    const meta = makerworldMetaFromDesign(
      designWith([{ modelName: "bracket.stl", modelType: "stl", protected: false }]),
    );

    expect(meta.parametricSource).toBeUndefined();
    expect(makerworldMetaFromDesign({ title: "No extension" }).parametricSource).toBeUndefined();
  });
});

// A design with print profiles downloads one profile's 3MF, which carries no .scad, so the sources need a
// request of their own. It costs one of the account's daily downloads, so it is only made when there is
// something to fetch.

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const designWithProfiles = (modelFiles: unknown[]) => ({
  id: 831106,
  title: "Keychain Creator",
  modelId: "model-1",
  instances: [{ id: "1", profileId: "profile-1" }],
  defaultInstanceId: "1",
  designExtension: { model_files: modelFiles },
});

const SOURCES_PATH = "/model?modelType=all&type=download";

function mockCloud(design: unknown, rawFiles: () => Response): string[] {
  const fetched: string[] = [];
  global.fetch = vi.fn<(input: RequestInfo | URL) => Promise<Response>>(async (input) => {
    const url = String(input);
    fetched.push(url);
    if (url.includes(SOURCES_PATH)) return rawFiles();
    if (url.includes("/design-service/design/")) return jsonResponse(200, design);
    if (url.includes("/design-service/instance/")) {
      return jsonResponse(200, { url: "https://example.com/profile.3mf" });
    }
    return jsonResponse(404, {});
  }) as unknown as typeof fetch;
  return fetched;
}

describe("resolveMakerworldViaCloudApi: generator scripts of a design with print profiles", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("points the import at the sources zip when the creator shared them", async () => {
    const fetched = mockCloud(designWithProfiles([scadFile("keychain.scad", false)]), () =>
      jsonResponse(200, { name: "", url: "https://makerworld.bblmw.com/831106/all.zip?key=k" }),
    );

    const result = await resolveMakerworldViaCloudApi("831106", null, "test-token");

    expect(result?.downloadUrl).toBe("https://example.com/profile.3mf");
    expect(result?.meta.parametricSource).toEqual({
      filenames: ["keychain.scad"],
      withheld: false,
      zipUrl: "https://makerworld.bblmw.com/831106/all.zip?key=k",
    });
    expect(fetched.filter((url) => url.includes(SOURCES_PATH))).toHaveLength(1);
  });

  it("spends no download on sources the creator withheld", async () => {
    const fetched = mockCloud(designWithProfiles([scadFile("panel.scad", true)]), () => {
      throw new Error("the withheld sources must not be requested");
    });

    const result = await resolveMakerworldViaCloudApi("3082544", null, "test-token");

    expect(result?.meta.parametricSource).toEqual({ filenames: ["panel.scad"], withheld: true });
    expect(fetched.some((url) => url.includes(SOURCES_PATH))).toBe(false);
  });

  it("imports the model anyway when the sources request is turned down", async () => {
    mockCloud(designWithProfiles([scadFile("keychain.scad", false)]), () => jsonResponse(403, {}));

    const result = await resolveMakerworldViaCloudApi("831106", null, "test-token");

    expect(result?.downloadUrl).toBe("https://example.com/profile.3mf");
    expect(result?.meta.parametricSource?.zipUrl).toBeNull();
  });

  it("asks for nothing extra for an ordinary model", async () => {
    const fetched = mockCloud(designWithProfiles([{ modelName: "bracket.stl", modelType: "stl" }]), () => {
      throw new Error("a model with no sources must not ask for any");
    });

    const result = await resolveMakerworldViaCloudApi("123", null, "test-token");

    expect(result?.meta.parametricSource).toBeUndefined();
    expect(fetched.some((url) => url.includes(SOURCES_PATH))).toBe(false);
  });
});

describe("resolveMakerworldSourcesUrl", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    resetCaptchaCooloffForTest();
    vi.restoreAllMocks();
  });

  // An import through Grab asks for the sources without going through the cloud API's own cooloff check.
  it("asks for nothing during the CAPTCHA cooloff, which a request would only extend", async () => {
    const fetched = mockCloud(designWithProfiles([]), () => {
      throw new Error("no request may reach MakerWorld during the cooloff");
    });
    noteCaptchaChallenge();

    expect(await resolveMakerworldSourcesUrl("831106", "test-token")).toBeNull();
    expect(fetched).toHaveLength(0);
  });
});

// An import through Grab brings the design the page holds, trimmed to fit the request. Grab 1.8.1 and older trim
// away the file list, so the design they send says nothing about a script -- and the import used to take that
// silence for "no script", bringing the plates and nothing to customize them with.
describe("openImportResponse: the scripts of a design imported through Grab", () => {
  const originalFetch = global.fetch;
  const MODEL_URL = "https://makerworld.com/en/models/831106";
  const PROFILE_FILE = "https://makerworld.bblmw.com/makerworld/model/831106/profile.3mf?exp=1&key=k";
  const SOURCES_ZIP = "https://makerworld.bblmw.com/831106/all.zip?key=k";

  afterEach(() => {
    global.fetch = originalFetch;
    resetCaptchaCooloffForTest();
    vi.restoreAllMocks();
  });

  function mockGrabImport(design: unknown): string[] {
    const fetched: string[] = [];
    global.fetch = vi.fn<(input: RequestInfo | URL) => Promise<Response>>(async (input) => {
      const url = String(input);
      fetched.push(url);
      if (url.includes(SOURCES_PATH)) return jsonResponse(200, { name: "", url: SOURCES_ZIP });
      if (url.endsWith("/design-service/design/831106")) return jsonResponse(200, design);
      if (url === PROFILE_FILE) {
        return new Response("3mf", { status: 200, headers: { "content-type": "application/octet-stream" } });
      }
      return jsonResponse(404, {});
    }) as unknown as typeof fetch;
    return fetched;
  }

  const grabImport = (sentDesign: Record<string, unknown>) =>
    openImportResponse(MODEL_URL, {
      url: MODEL_URL,
      resolved_download_url: PROFILE_FILE,
      resolved_instance_id: "1",
      makerworld_design: sentDesign,
      makerworld_cookie: "token=test-token",
    });

  it("reads the script off MakerWorld's design when Grab sent no file list", async () => {
    const fetched = mockGrabImport(designWithProfiles([scadFile("keychain_customizable.scad", false)]));

    // What a Grab from before it kept the file list sends: the pictures, and no model_files.
    const result = await grabImport({
      id: 831106,
      title: "Keychain Creator",
      designExtension: { design_pictures: [] },
    });
    await result.response.body?.cancel();

    expect(result.meta.parametricSource).toEqual({
      filenames: ["keychain_customizable.scad"],
      withheld: false,
      zipUrl: SOURCES_ZIP,
    });
    expect(fetched.filter((url) => url.includes(SOURCES_PATH))).toHaveLength(1);
  });

  it("takes the file list Grab sent at its word, and asks MakerWorld nothing it already said", async () => {
    const fetched = mockGrabImport(designWithProfiles([]));

    const result = await grabImport({ id: 831106, designExtension: { model_files: [] } });
    await result.response.body?.cancel();

    expect(result.meta.parametricSource).toBeUndefined();
    expect(fetched.some((url) => url.includes("/design-service/design/"))).toBe(false);
  });

  it("fetches the script Grab's file list names", async () => {
    const fetched = mockGrabImport(designWithProfiles([]));

    const result = await grabImport({
      id: 831106,
      designExtension: { model_files: [{ modelName: "keychain.scad", modelType: "scad", protected: false }] },
    });
    await result.response.body?.cancel();

    expect(result.meta.parametricSource?.zipUrl).toBe(SOURCES_ZIP);
    expect(fetched.some((url) => url.endsWith("/design-service/design/831106"))).toBe(false);
  });

  it("spends no download on a script MakerWorld's design says is withheld", async () => {
    const fetched = mockGrabImport(designWithProfiles([scadFile("panel.scad", true)]));

    const result = await grabImport({ id: 831106, designExtension: { design_pictures: [] } });
    await result.response.body?.cancel();

    expect(result.meta.parametricSource).toEqual({ filenames: ["panel.scad"], withheld: true });
    expect(fetched.some((url) => url.includes(SOURCES_PATH))).toBe(false);
  });

  it("imports the plates anyway when the design can't be read", async () => {
    noteCaptchaChallenge();
    const fetched = mockGrabImport(designWithProfiles([scadFile("keychain.scad", false)]));

    const result = await grabImport({ id: 831106, designExtension: { design_pictures: [] } });
    await result.response.body?.cancel();

    expect(result.meta.parametricSource).toBeUndefined();
    expect(fetched.some((url) => url.includes("/design-service/"))).toBe(false);
  });
});

// Q11: the design's raw files for what a profile's 3MF doesn't carry. Through Grab, only from one that sends the
// import's switch: an older Grab's design lists scripts alone, and reading the design again for each of its imports
// could bring MakerWorld's CAPTCHA.
describe("openImportResponse: a Grab import's site files", () => {
  const originalFetch = global.fetch;
  const MODEL_URL = "https://makerworld.com/en/models/831106";
  const PROFILE_FILE = "https://makerworld.bblmw.com/makerworld/model/831106/profile.3mf?exp=1&key=k";
  const RAW_ZIP = "https://makerworld.bblmw.com/831106/all.zip?key=k";
  const SENT = { id: 831106, designExtension: { model_files: [{ modelName: "Assembly.pdf", modelType: "" }] } };

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  function mockGrab(): string[] {
    const fetched: string[] = [];
    global.fetch = vi.fn<(input: RequestInfo | URL) => Promise<Response>>(async (input) => {
      const url = String(input);
      fetched.push(url);
      if (url.includes(SOURCES_PATH)) return jsonResponse(200, { name: "", url: RAW_ZIP });
      if (url === PROFILE_FILE) return new Response("3mf", { status: 200 });
      return jsonResponse(404, {});
    }) as unknown as typeof fetch;
    return fetched;
  }

  const open = async (extra: Record<string, unknown>) => {
    const result = await openImportResponse(MODEL_URL, {
      url: MODEL_URL,
      resolved_download_url: PROFILE_FILE,
      resolved_instance_id: "1",
      makerworld_design: SENT,
      makerworld_cookie: "token=test-token",
      ...extra,
    });
    await result.response.body?.cancel();
    return result.meta.siteFilesZipUrl;
  };

  it("asks for the raw files a new Grab's design lists, with the import's switch on", async () => {
    const fetched = mockGrab();
    expect(await open({ makerworldSiteFiles: true, include_supporting_files: true })).toBe(RAW_ZIP);
    expect(fetched.filter((url) => url.includes(SOURCES_PATH))).toHaveLength(1);
  });

  it("reads a new Grab's list in its folders, trimmed as it sends it, as it reads MakerWorld's own", async () => {
    mockGrab();
    const result = await openImportResponse(MODEL_URL, {
      url: MODEL_URL,
      resolved_download_url: PROFILE_FILE,
      resolved_instance_id: "1",
      makerworld_design: {
        id: 831106,
        designExtension: {
          model_files: [
            { isDir: true, dirName: "Docs", children: [{ modelName: "guide.pdf", modelType: "", protected: false }] },
            { modelName: "box.scad", modelType: "scad", protected: true },
          ],
        },
      },
      makerworld_cookie: "token=test-token",
      makerworldSiteFiles: true,
      include_supporting_files: true,
    });
    await result.response.body?.cancel();
    expect(result.meta.siteFilesListed).toEqual([{ name: "guide.pdf", folder: "Docs" }]);
    expect(result.meta.siteFilesZipUrl).toBe(RAW_ZIP);
  });

  it("asks nothing more, and lists nothing, where Grab downloaded the raw files: the import reads that zip", async () => {
    const fetched = mockGrab();
    const result = await openImportResponse(MODEL_URL, {
      url: MODEL_URL,
      resolved_download_url: PROFILE_FILE,
      resolved_instance_id: null,
      makerworld_design: SENT,
      makerworld_cookie: "token=test-token",
      makerworldSiteFiles: true,
      include_supporting_files: true,
    });
    await result.response.body?.cancel();
    expect([result.meta.siteFilesZipUrl, result.meta.siteFilesListed]).toEqual([null, null]);
    expect(fetched.some((url) => url.includes(SOURCES_PATH))).toBe(false);
  });

  it("asks nothing for an older Grab, which sends no switch, nor with the switch off", async () => {
    const fetched = mockGrab();
    expect(await open({ makerworldSiteFiles: true })).toBeNull();
    expect(await open({ makerworldSiteFiles: false, include_supporting_files: false })).toBeNull();
    expect(fetched.some((url) => url.includes("/design-service/"))).toBe(false);
  });
});

describe("resolveMakerworldSiteFilesUrl", () => {
  const originalFetch = global.fetch;
  const listing = (modelFiles: unknown[]) => designWith(modelFiles) as Record<string, unknown>;

  afterEach(() => {
    global.fetch = originalFetch;
    resetCaptchaCooloffForTest();
    vi.restoreAllMocks();
  });

  it("uses the scripts' zip where it's fetched already: it's the same zip, and no second download", async () => {
    const fetched = mockCloud(designWithProfiles([]), () => {
      throw new Error("the scripts' zip holds the rest already");
    });
    const source = { filenames: ["keychain.scad"], withheld: false, zipUrl: "https://example.com/all.zip" };
    expect(await resolveMakerworldSiteFilesUrl("1", listing([]), source, "test-token")).toBe(source.zipUrl);
    expect(fetched).toHaveLength(0);
  });

  it("doesn't ask again for the scripts' zip where that ask failed", async () => {
    const fetched = mockCloud(designWithProfiles([]), () => {
      throw new Error("the scripts' zip was asked for already");
    });
    const source = { filenames: ["keychain.scad"], withheld: false, zipUrl: null };
    const files = [{ modelName: "Assembly.pdf", modelType: "" }];
    expect(await resolveMakerworldSiteFilesUrl("1", listing(files), source, "test-token")).toBeNull();
    expect(fetched).toHaveLength(0);
  });

  it("spends no download on a design whose list names nothing kept beside a profile", async () => {
    const fetched = mockCloud(designWithProfiles([]), () => {
      throw new Error("nothing worth a download");
    });
    const files = [
      { modelName: "bracket.stl", modelType: "stl" },
      // The profile is the model's print: another's sliced file isn't kept beside it.
      { modelName: "bracket.gcode.3mf", modelType: "" },
      scadFile("panel.scad", true),
      { modelName: "Models", isDir: true, children: [{ modelName: "bracket.3mf", modelType: "3mf" }] },
      { modelName: "Thumbs.db", modelType: "" },
    ];
    expect(await resolveMakerworldSiteFilesUrl("1", listing(files), undefined, "test-token")).toBeNull();
    expect(fetched).toHaveLength(0);
  });

  it("leaves them out on a CAPTCHA without starting the cooloff, as an optional request changes no state", async () => {
    const fetched = mockCloud(designWithProfiles([]), () => jsonResponse(200, { captchaId: "challenge" }));
    const files = [{ modelName: "Assembly.pdf", modelType: "" }];
    expect(await resolveMakerworldSiteFilesUrl("1", listing(files), undefined, "test-token")).toBeNull();
    expect(fetched).toHaveLength(1);
    expect(makerworldCaptchaCooloffActive()).toBe(false);
  });

  it("asks nothing during the CAPTCHA cooloff, which a request would only extend", async () => {
    const fetched = mockCloud(designWithProfiles([]), () => {
      throw new Error("no request may reach MakerWorld during the cooloff");
    });
    noteCaptchaChallenge();
    const files = [{ modelName: "Assembly.pdf", modelType: "" }];
    expect(await resolveMakerworldSiteFilesUrl("1", listing(files), undefined, "test-token")).toBeNull();
    expect(fetched).toHaveLength(0);
  });
});
