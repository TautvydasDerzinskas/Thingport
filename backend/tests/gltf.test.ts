import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import sharp from "sharp";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import { STORAGE } from "../src/config";
import { HttpError } from "../src/utils/fileUtils";
import { gltfFileReferences, packGltf, packGltfFiles } from "../src/services/gltfPacker";
import { glbWithoutTextures, loadGlbScene } from "../src/services/gltfScene";
import { renderModelImage } from "../src/services/modelImageRender";
import { checkModelQuality } from "../src/services/modelQualityCheck";
import { NOT_IMPORTED_DIR, consumeFolder, setConsumeSettings } from "../src/services/consumeService";

// A model whose first file is named here fails to go in, as one would on a full disk.
const failingPlates = vi.hoisted(() => new Set<string>());
vi.mock("../src/services/printCreation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/services/printCreation")>();
  const createPrint: typeof actual.createPrint = async (...args) => {
    if (failingPlates.has(args[3][0]?.filename)) throw new Error("No space left on device");
    return actual.createPrint(...args);
  };
  return { ...actual, createPrint };
});

const app = createApp();

// A closed cube `edge` metres wide, as a glTF exporter writes one: its geometry in a .bin, a texture beside it.
function cubeGltf({ edge = 0.02, binUri = "scene.bin", imageUri = "textures/base.png" } = {}) {
  const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [i & 1, (i >> 1) & 1, (i >> 2) & 1].map((v) => v * edge));
  const positions = new Float32Array(corners.flat());
  const uvs = new Float32Array(corners.flatMap(([x, y]) => [x / edge, y / edge]));
  const faces = [
    [0, 2, 3, 1],
    [4, 5, 7, 6],
    [0, 1, 5, 4],
    [2, 6, 7, 3],
    [0, 4, 6, 2],
    [1, 3, 7, 5],
  ];
  const indices = new Uint16Array(faces.flatMap(([a, b, c, d]) => [a, b, c, a, c, d]));
  const bin = Buffer.concat([Buffer.from(positions.buffer), Buffer.from(uvs.buffer), Buffer.from(indices.buffer)]);
  const json = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, indices: 2, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 }, baseColorFactor: [0.2, 0.4, 0.8, 1] } }],
    textures: [{ source: 0, sampler: 0 }],
    samplers: [{}],
    images: [{ uri: imageUri }],
    buffers: [{ uri: binUri, byteLength: bin.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: positions.byteLength },
      { buffer: 0, byteOffset: positions.byteLength, byteLength: uvs.byteLength },
      { buffer: 0, byteOffset: positions.byteLength + uvs.byteLength, byteLength: indices.byteLength },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 8, type: "VEC3", min: [0, 0, 0], max: [edge, edge, edge] },
      { bufferView: 1, componentType: 5126, count: 8, type: "VEC2" },
      { bufferView: 2, componentType: 5123, count: indices.length, type: "SCALAR" },
    ],
  };
  return { json, gltf: Buffer.from(JSON.stringify(json)), bin };
}

const png = () =>
  sharp({ create: { width: 4, height: 4, channels: 3, background: "#3366cc" } })
    .png()
    .toBuffer();

/** The JSON and binary chunks of a .glb, checking its header on the way. */
function readGlb(glb: Buffer) {
  expect(glb.readUInt32LE(0)).toBe(0x46546c67);
  expect(glb.readUInt32LE(4)).toBe(2);
  expect(glb.readUInt32LE(8)).toBe(glb.length);
  const jsonLength = glb.readUInt32LE(12);
  expect(jsonLength % 4).toBe(0);
  const json = JSON.parse(glb.subarray(20, 20 + jsonLength).toString("utf8"));
  const binStart = 20 + jsonLength;
  if (binStart === glb.length) return { json, bin: Buffer.alloc(0) };
  expect(glb.readUInt32LE(binStart + 4)).toBe(0x004e4942);
  const bin = glb.subarray(binStart + 8, binStart + 8 + glb.readUInt32LE(binStart));
  return { json, bin };
}

const reader = (files: Record<string, Buffer>) => async (uri: string) => files[uri] ?? null;

let tmp: string;
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gltf-test-"));
});
afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("packing a .gltf into a .glb", () => {
  it("lists the files a .gltf points at, but not data URIs or web addresses", () => {
    const { json } = cubeGltf();
    json.buffers.push({ uri: "data:application/octet-stream;base64,AAAA", byteLength: 3 });
    json.images.push({ uri: "https://example.com/remote.png" }, { uri: "textures/base.png" });
    expect(gltfFileReferences(Buffer.from(JSON.stringify(json)))).toEqual(["scene.bin", "textures/base.png"]);
  });

  it("embeds the buffer and texture, with every view moved to where its bytes now are", async () => {
    const { gltf, bin } = cubeGltf();
    const texture = await png();
    const glb = await packGltf(gltf, "scene.gltf", reader({ "scene.bin": bin, "textures/base.png": texture }));
    const { json, bin: packedBin } = readGlb(glb);

    expect(json.buffers).toEqual([{ byteLength: packedBin.length }]);
    expect(json.buffers[0].uri).toBeUndefined();
    expect(packedBin.subarray(0, bin.length).equals(bin)).toBe(true);
    // The texture after the geometry, on a 4-byte boundary, in a view of its own.
    expect(json.images).toEqual([{ bufferView: 3, mimeType: "image/png" }]);
    const view = json.bufferViews[3];
    expect(view.byteOffset % 4).toBe(0);
    expect(packedBin.subarray(view.byteOffset, view.byteOffset + view.byteLength).equals(texture)).toBe(true);
    expect(json.bufferViews.every((v: { buffer: number }) => v.buffer === 0)).toBe(true);
  });

  it("joins several buffers into one, padding each so the next starts aligned", async () => {
    const { json, bin } = cubeGltf();
    // Three bytes of nothing first, so the real buffer would start misaligned if it weren't padded.
    json.buffers.unshift({ uri: "pad.bin", byteLength: 3 });
    for (const view of json.bufferViews) view.buffer = 1;
    const glb = await packGltf(
      Buffer.from(JSON.stringify(json)),
      "scene.gltf",
      reader({ "pad.bin": Buffer.from([1, 2, 3]), "scene.bin": bin }),
    );
    const { json: packed, bin: packedBin } = readGlb(glb);
    expect(packed.bufferViews[0].byteOffset).toBe(4);
    expect(packedBin.subarray(4, 4 + bin.length).equals(bin)).toBe(true);
  });

  it("reads buffers and images given inline as data URIs", async () => {
    const { json, bin } = cubeGltf();
    const texture = await png();
    json.buffers[0].uri = `data:application/octet-stream;base64,${bin.toString("base64")}`;
    json.images[0].uri = `data:image/png;base64,${texture.toString("base64")}`;
    const { json: packed, bin: packedBin } = readGlb(
      await packGltf(Buffer.from(JSON.stringify(json)), "scene.gltf", reader({})),
    );
    expect(packedBin.subarray(0, bin.length).equals(bin)).toBe(true);
    expect(packed.images[0]).toEqual({ bufferView: 3, mimeType: "image/png" });
  });

  it("refuses a .gltf whose .bin isn't there, naming the file it needs", async () => {
    const { gltf } = cubeGltf();
    const packing = packGltf(gltf, "scene.gltf", reader({}));
    await expect(packing).rejects.toBeInstanceOf(HttpError);
    await expect(packing).rejects.toThrow("scene.gltf needs scene.bin, which wasn't uploaded with it");
  });

  it("refuses a .bin shorter than the .gltf says, and a file that isn't glTF at all", async () => {
    const { gltf, bin } = cubeGltf();
    await expect(packGltf(gltf, "scene.gltf", reader({ "scene.bin": bin.subarray(0, 10) }))).rejects.toThrow("shorter");
    await expect(packGltf(Buffer.from("not json"), "broken.gltf", reader({}))).rejects.toThrow(
      "broken.gltf isn't a readable glTF file",
    );
    await expect(packGltf(Buffer.from("[]"), "list.gltf", reader({}))).rejects.toThrow("isn't a readable glTF");
  });

  it("treats a garbled inline data URI as missing: a 400 for a buffer, a skipped texture for an image", async () => {
    const { json, bin } = cubeGltf();
    json.buffers[0].uri = "data:,%";
    const packing = packGltf(Buffer.from(JSON.stringify(json)), "scene.gltf", reader({}));
    await expect(packing).rejects.toBeInstanceOf(HttpError);
    await expect(packing).rejects.toThrow("scene.gltf needs data:,%");

    const { json: withImage } = cubeGltf();
    withImage.images[0].uri = "data:image/png,%E0%A4%A";
    const { json: packed } = readGlb(
      await packGltf(Buffer.from(JSON.stringify(withImage)), "scene.gltf", reader({ "scene.bin": bin })),
    );
    expect(packed.images).toEqual([{ uri: "data:image/png,%E0%A4%A" }]);
  });

  it("keeps the scene when a texture is missing, still pointing where it did", async () => {
    const { gltf, bin } = cubeGltf();
    const { json } = readGlb(await packGltf(gltf, "scene.gltf", reader({ "scene.bin": bin })));
    expect(json.images).toEqual([{ uri: "textures/base.png" }]);
  });

  it("never reads a web address, even for a buffer", async () => {
    const { gltf } = cubeGltf({ binUri: "https://example.com/scene.bin" });
    let asked = false;
    await expect(
      packGltf(gltf, "scene.gltf", async () => {
        asked = true;
        return Buffer.alloc(1000);
      }),
    ).rejects.toThrow("needs https://example.com/scene.bin");
    expect(asked).toBe(false);
  });
});

describe("finding what a .gltf points at among files", () => {
  const write = (name: string, data: Buffer) => {
    const p = path.join(tmp, `${Math.random().toString(36).slice(2)}-${path.basename(name)}`);
    fs.writeFileSync(p, data);
    return { name, path: p };
  };
  const tempPath = () => path.join(tmp, `${Math.random().toString(36).slice(2)}.glb`);
  const made = (_: unknown, glbPath: string, glbName: string) => ({ name: glbName, path: glbPath });

  it("follows the paths from the .gltf's own folder, URL-encoded names included", async () => {
    const { gltf, bin } = cubeGltf({ imageUri: "tex%20folder/base%20color.png" });
    const files = [
      write("Laptop/scene.gltf", gltf),
      write("Laptop/scene.bin", bin),
      write("Laptop/tex folder/base color.png", await png()),
      write("Laptop/license.txt", Buffer.from("CC-BY")),
    ];
    const { files: left, packed } = await packGltfFiles(files, tempPath, made);
    expect(left.map((f) => f.name)).toEqual(["Laptop/scene.glb", "Laptop/license.txt"]);
    expect(packed.map((f) => f.name).toSorted()).toEqual([
      "Laptop/scene.bin",
      "Laptop/scene.gltf",
      "Laptop/tex folder/base color.png",
    ]);
    const { json } = readGlb(fs.readFileSync(left[0].path));
    expect(json.images[0].uri).toBeUndefined();
  });

  it("finds a file whose name the scene writes decomposed, now that names are kept composed", async () => {
    // The scene says "cafe" and a combining accent; the file came in named with the one composed "é".
    const { gltf, bin } = cubeGltf({ binUri: "cafe%CC%81.bin", imageUri: "base.png" });
    const files = [write("scene.gltf", gltf), write("caf\u00e9.bin", bin), write("base.png", await png())];
    const { files: left, packed } = await packGltfFiles(files, tempPath, made);
    expect(left.map((f) => f.name)).toEqual(["scene.glb"]);
    expect(packed.map((f) => f.name)).toContain("caf\u00e9.bin");
  });

  it("takes the file named exactly as the scene writes it over one that only composes the same", async () => {
    const { gltf, bin } = cubeGltf({ binUri: "cafe%CC%81.bin", imageUri: "base.png" });
    const composed = write("caf\u00e9.bin", Buffer.alloc(bin.length));
    const decomposed = write("cafe\u0301.bin", bin);
    const { packed } = await packGltfFiles(
      [write("scene.gltf", gltf), composed, decomposed, write("base.png", await png())],
      tempPath,
      made,
    );
    expect(packed).toContain(decomposed);
    expect(packed).not.toContain(composed);
  });

  it("types a texture by the file it was found as, not by how the scene or the upload spells its name", async () => {
    const { gltf, bin } = cubeGltf({ imageUri: "base.jpg%20" });
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]);
    for (const sent of ["base.jpg", "base.jpg "]) {
      const files = [write("scene.gltf", gltf), write("scene.bin", bin), write(sent, jpeg)];
      const { files: left } = await packGltfFiles(files, tempPath, made);
      expect(readGlb(fs.readFileSync(left[0].path)).json.images[0].mimeType).toBe("image/jpeg");
    }
  });

  it("finds a file sent with spaces by its whole path, never one of its name in another folder", async () => {
    const { gltf, bin } = cubeGltf({ imageUri: "textures/base.png" });
    const texture = await png();
    const preview = write("previews/base.png ", Buffer.from("not this one"));
    const files = [write("scene.gltf", gltf), write("scene.bin", bin), write("textures/base.png ", texture), preview];
    const { files: left, packed } = await packGltfFiles(files, tempPath, made);
    expect(packed.map((f) => f.name)).toContain("textures/base.png ");
    expect(left).toContain(preview);
    // Its whole path over a file of its name that came without a folder.
    const bare = write("base.png ", Buffer.from("nor this one"));
    const both = await packGltfFiles(
      [write("scene.gltf", gltf), write("scene.bin", bin), write("textures/base.png ", texture), bare],
      tempPath,
      made,
    );
    expect(both.packed.map((f) => f.name)).toContain("textures/base.png ");
    expect(both.files).toContain(bare);
    // Its whole path, sent with a space, over a file of its exact name that came without a folder.
    const exactBare = write("base.png", Buffer.from("not this either"));
    const named = await packGltfFiles(
      [write("scene.gltf", gltf), write("scene.bin", bin), write("textures/base.png ", texture), exactBare],
      tempPath,
      made,
    );
    expect(named.packed.map((f) => f.name)).toContain("textures/base.png ");
    expect(named.files).toContain(exactBare);
    // Only the preview, sent with a space: another folder's, so the scene goes without it.
    const alone = await packGltfFiles([write("scene.gltf", gltf), write("scene.bin", bin), preview], tempPath, made);
    expect(alone.files).toContain(preview);
  });

  it("doesn't take a file of a texture's name from another folder for a scene at the top", async () => {
    const { gltf, bin } = cubeGltf({ imageUri: "textures/base.png" });
    const preview = write("previews/base.png", await png());
    const { files: left, packed } = await packGltfFiles(
      [write("scene.gltf", gltf), write("scene.bin", bin), preview],
      tempPath,
      made,
    );
    expect(packed).not.toContain(preview);
    expect(left).toContain(preview);
  });

  it("takes a file sent without a folder, with a space, for a scene in a folder, but not one from another folder", async () => {
    const { gltf, bin } = cubeGltf({ binUri: "mesh.bin", imageUri: "base.png" });
    const bare = write("mesh.bin ", bin);
    const loose = { looseNames: true };
    const { packed } = await packGltfFiles([write("left/scene.gltf", gltf), bare], tempPath, made, loose);
    expect(packed).toContain(bare);
    await expect(
      packGltfFiles([write("left/scene.gltf", gltf), write("right/mesh.bin ", bin)], tempPath, made, loose),
    ).rejects.toThrow("mesh.bin");
    // From a folder read from disk, as the consume folder's, a file at the top is the top's, not the scene's.
    await expect(
      packGltfFiles([write("left/scene.gltf", gltf), write("mesh.bin", bin)], tempPath, made),
    ).rejects.toThrow("mesh.bin");
  });

  it("takes the one file of a scene's path in another case before a padded one of the same name", async () => {
    const { gltf, bin } = cubeGltf({ imageUri: "Base.png" });
    const exact = write("base.png", await png());
    const padded = write("base.png ", Buffer.from("not this one"));
    const { files: left, packed } = await packGltfFiles(
      [write("scene.gltf", gltf), write("scene.bin", bin), exact, padded],
      tempPath,
      made,
    );
    expect(packed).toContain(exact);
    expect(left).toContain(padded);
  });

  it("matches a folder read from disk as spelled, a file's name in any case", async () => {
    const { gltf, bin } = cubeGltf({ imageUri: "base.png" });
    const scene = () => [write("left/scene.gltf", gltf), write("left/scene.bin", bin)];
    for (const name of ["Left/base.png", "Left/base.png "]) {
      const other = write(name, Buffer.from("another folder"));
      const { packed } = await packGltfFiles([...scene(), other], tempPath, made);
      expect(packed).not.toContain(other);
    }
    const ours = write("left/Base.png", await png());
    const { packed } = await packGltfFiles([...scene(), ours], tempPath, made);
    expect(packed).toContain(ours);
  });

  it("tells a folder read from disk composed otherwise apart, its own folder's padded file still taken", async () => {
    const composed = "caf\u00e9";
    const decomposed = "cafe\u0301";
    const { gltf, bin } = cubeGltf({ imageUri: "base.png" });
    const scene = () => [write(`${composed}/scene.gltf`, gltf), write(`${composed}/scene.bin`, bin)];
    // Another folder where names aren't composed on disk: neither its file of the name, its padded file nor one in
    // another case is taken.
    for (const name of [`${decomposed}/base.png`, `${decomposed}/base.png `, `${decomposed}/Base.png`]) {
      const other = write(name, Buffer.from("another folder"));
      const { packed } = await packGltfFiles([...scene(), other], tempPath, made);
      expect(packed).not.toContain(other);
    }
    const ours = write(`${composed}/base.png `, await png());
    expect((await packGltfFiles([...scene(), ours], tempPath, made)).packed).toContain(ours);
    // Past the scene's own folder, what it writes may be composed either way.
    const written = cubeGltf({ imageUri: "te\u0301x/base.png" });
    const inside = write(`${composed}/t\u00e9x/base.png`, await png());
    const { packed } = await packGltfFiles(
      [write(`${composed}/scene.gltf`, written.gltf), write(`${composed}/scene.bin`, written.bin), inside],
      tempPath,
      made,
    );
    expect(packed).toContain(inside);
  });

  it("takes a file from the folder a scene read from disk names as written before one only composed alike", async () => {
    const { gltf, bin } = cubeGltf({ imageUri: "t\u00e9x/base.png" });
    const named = write("left/t\u00e9x/base.png ", await png());
    const alias = write("left/te\u0301x/Base.png", Buffer.from("another folder"));
    const { packed } = await packGltfFiles(
      [write("left/scene.gltf", gltf), write("left/scene.bin", bin), named, alias],
      tempPath,
      made,
    );
    expect(packed).toContain(named);
    expect(packed).not.toContain(alias);
  });

  it("takes a caller's file from the folder as the scene writes it before one in another case", async () => {
    const { gltf, bin } = cubeGltf({ imageUri: "textures/base.png" });
    const named = write("textures/base.png ", await png());
    const other = write("Textures/Base.png", Buffer.from("another image"));
    const { packed } = await packGltfFiles(
      [write("scene.gltf", gltf), write("scene.bin", bin), named, other],
      tempPath,
      made,
      { looseNames: true },
    );
    expect(packed).toContain(named);
    expect(packed).not.toContain(other);
  });

  it("takes neither of two files sent under the exact name a scene writes, whichever came first", async () => {
    const { gltf, bin } = cubeGltf();
    const packing = packGltfFiles(
      [write("scene.gltf", gltf), write("scene.bin", bin), write("scene.bin", bin)],
      tempPath,
      made,
    );
    await expect(packing).rejects.toThrow("needs scene.bin");
  });

  it("takes a file from the folder spelled as the scene writes it before one only composed alike", async () => {
    const { gltf, bin } = cubeGltf({ imageUri: "\u00e9/base.png" });
    const asWritten = write("\u00e9/base.png ", await png());
    const composed = write("e\u0301/base.png", Buffer.from("another image"));
    const { packed } = await packGltfFiles(
      [write("scene.gltf", gltf), write("scene.bin", bin), asWritten, composed],
      tempPath,
      made,
    );
    expect(packed).toContain(asWritten);
    expect(packed).not.toContain(composed);
  });

  it("takes a file for a bare name only from the scene's own folder, never a folder below it", async () => {
    const { gltf, bin } = cubeGltf({ imageUri: "base.png" });
    const below = write("left/textures/base.png", await png());
    const { files: left, packed } = await packGltfFiles(
      [write("left/scene.gltf", gltf), write("left/scene.bin", bin), below],
      tempPath,
      made,
    );
    expect(packed).not.toContain(below);
    expect(left).toContain(below);
  });

  it("reads only a file's name as kept in a folder read from disk, never its folders", async () => {
    const { gltf, bin } = cubeGltf({ imageUri: "textures/base.png" });
    const elsewhere = () => write("left/textures /base.png", Buffer.from("another folder"));
    const scene = () => [write("left/scene.gltf", gltf), write("left/scene.bin", bin)];
    // "textures " is another folder on disk.
    const strict = await packGltfFiles([...scene(), elsewhere()], tempPath, made);
    expect(strict.packed.map((f) => f.name)).not.toContain("left/textures /base.png");
    // A caller's names may have been padded on the way.
    const loose = await packGltfFiles([...scene(), elsewhere()], tempPath, made, { looseNames: true });
    expect(loose.packed.map((f) => f.name)).toContain("left/textures /base.png");
    // A padded name in the right folder is still taken.
    const padded = await packGltfFiles([...scene(), write("left/textures/base.png ", await png())], tempPath, made);
    expect(padded.packed.map((f) => f.name)).toContain("left/textures/base.png ");
  });

  it("never reads a scene's way up out of its folder as a folder of its own", async () => {
    const other = write("imported-file/base.png ", await png());
    const pack = (imageUri: string) => {
      const { gltf, bin } = cubeGltf({ binUri: "scene.bin", imageUri });
      return packGltfFiles([write("left/scene.gltf", gltf), write("left/scene.bin", bin), other], tempPath, made, {
        looseNames: true,
      });
    };
    // Named by its path, padded: taken by its path as kept.
    expect((await pack("../imported-file/base.png")).packed).toContain(other);
    // A way up out of the scene's folder names no folder: the same file isn't taken for it.
    const up = await pack("../../base.png");
    expect(up.packed).not.toContain(other);
    expect(up.files).toContain(other);
  });

  it("matches by file name alone when the files came without folders, as an upload's do", async () => {
    const { gltf, bin } = cubeGltf();
    const files = [write("scene.gltf", gltf), write("scene.bin", bin), write("base.png", await png())];
    const { files: left } = await packGltfFiles(files, tempPath, made);
    expect(left.map((f) => f.name)).toEqual(["scene.glb"]);
  });

  it("leaves a texture out when two files share its name and neither is on its path", async () => {
    const { gltf, bin } = cubeGltf({ imageUri: "base.png" });
    const files = [
      write("Model/scene.gltf", gltf),
      write("Model/scene.bin", bin),
      write("Model/a/base.png", await png()),
      write("Model/b/base.png", await png()),
    ];
    const { files: left } = await packGltfFiles(files, tempPath, made);
    expect(left.map((f) => f.name)).toEqual(["Model/scene.glb", "Model/a/base.png", "Model/b/base.png"]);
  });

  it("doesn't take a file of the same name from another model's folder", async () => {
    const { gltf, bin } = cubeGltf({ imageUri: "base.png" });
    const files = [write("Shelf/scene.gltf", gltf), write("Shelf/scene.bin", bin), write("Desk/base.png", await png())];
    const { files: left } = await packGltfFiles(files, tempPath, made);
    expect(left.map((f) => f.name)).toEqual(["Shelf/scene.glb", "Desk/base.png"]);
    expect(readGlb(fs.readFileSync(left[0].path)).json.images).toEqual([{ uri: "base.png" }]);
  });

  it("doesn't reach outside the files it's given for a path climbing out of the folder", async () => {
    const outside = path.join(tmp, "outside.bin");
    const { gltf, bin } = cubeGltf({ binUri: "../outside.bin" });
    fs.writeFileSync(outside, bin);
    await expect(packGltfFiles([write("Model/scene.gltf", gltf)], tempPath, made)).rejects.toThrow(
      "needs ../outside.bin",
    );
  });

  it("returns the files untouched when there is no .gltf", async () => {
    const files = [write("a.stl", Buffer.from("solid a endsolid"))];
    expect(await packGltfFiles(files, tempPath, made)).toEqual({ files, packed: [] });
  });
});

describe("reading a .glb on the server", () => {
  async function cubeGlb(edge = 0.02) {
    const { gltf, bin } = cubeGltf({ edge });
    const glbPath = path.join(tmp, `cube-${edge}.glb`);
    fs.writeFileSync(
      glbPath,
      await packGltf(gltf, "scene.gltf", reader({ "scene.bin": bin, "textures/base.png": await png() })),
    );
    return glbPath;
  }

  it("drops the pictures but keeps the geometry and the materials' own colours", async () => {
    const glb = fs.readFileSync(await cubeGlb());
    const { json } = readGlb(Buffer.from(glbWithoutTextures(glb)!));
    expect(json.images).toBeUndefined();
    expect(json.textures).toBeUndefined();
    expect(json.materials).toEqual([{ pbrMetallicRoughness: { baseColorFactor: [0.2, 0.4, 0.8, 1] } }]);
    expect(json.meshes[0].primitives[0].material).toBe(0);
  });

  it("loads the scene in millimetres", async () => {
    const THREE = await import("three");
    const scene = await loadGlbScene(await cubeGlb());
    expect(typeof scene).not.toBe("string");
    const size = new THREE.Box3().setFromObject(scene as import("three").Object3D).getSize(new THREE.Vector3());
    expect(size.x).toBeCloseTo(20);
    expect(size.y).toBeCloseTo(20);
  });

  it("refuses what it can't decode here, and what isn't a .glb", async () => {
    const { gltf, bin } = cubeGltf();
    const json = JSON.parse(gltf.toString());
    json.extensionsUsed = json.extensionsRequired = ["KHR_draco_mesh_compression"];
    const draco = path.join(tmp, "draco.glb");
    fs.writeFileSync(
      draco,
      await packGltf(Buffer.from(JSON.stringify(json)), "draco.gltf", reader({ "scene.bin": bin })),
    );
    expect(await loadGlbScene(draco)).toBe("unsupported");

    const notGlb = path.join(tmp, "plain.glb");
    fs.writeFileSync(notGlb, gltf);
    expect(await loadGlbScene(notGlb)).toBe("unsupported");
  });

  it("draws a picture of it", async () => {
    const out = path.join(tmp, "cube.png");
    expect(await renderModelImage(await cubeGlb(), out, ".glb", { size: 64, color: "#888888" })).toMatchObject({
      status: "ok",
    });
    const { width, height } = await sharp(out).metadata();
    expect([width, height]).toEqual([64, 64]);
  });

  it("checks it at its size in millimetres, so a glTF in metres isn't called too small", async () => {
    const report = await checkModelQuality(await cubeGlb(), ".glb");
    expect(typeof report).not.toBe("string");
    if (typeof report === "string") return;
    expect(report.size.map((v) => Math.round(v))).toEqual([20, 20, 20]);
    expect(report.issues.map((issue) => issue.code)).not.toContain("tooSmall");
  });

  it("calls a garbled .glb unreadable", async () => {
    const garbled = path.join(tmp, "garbled.glb");
    const glb = fs.readFileSync(await cubeGlb());
    // Cut inside the geometry: the texture at the end is dropped on the server anyway.
    fs.writeFileSync(garbled, glb.subarray(0, 20 + glb.readUInt32LE(12) + 8 + 50));
    const report = await checkModelQuality(garbled, ".glb");
    expect(typeof report === "string" ? report : report.issues.map((i) => i.code)).toEqual(["unreadable"]);
  });
});

describe("uploading and consuming a .gltf", () => {
  let token: string;
  let userId: string;
  const auth = (req: request.Test) => req.set("Authorization", `Bearer ${token}`);

  beforeAll(async () => {
    const res = await request(app)
      .post("/api/register")
      .send({ displayName: "glTF", email: `gltf-${Date.now()}@example.com`, password: "password123" });
    token = res.body.token;
    userId = res.body.user.id;
  });

  afterAll(async () => {
    await prisma.setting.deleteMany({ where: { key: { in: ["consume_mode", "consume_user_id"] } } });
  });

  function upload(name: string, data: Buffer) {
    // supertest names the upload after the file, so each one gets a folder of its own.
    const p = path.join(fs.mkdtempSync(path.join(tmp, "upload-")), name);
    fs.writeFileSync(p, data);
    return p;
  }

  it("packs a scene whose name came with stray spaces, as it would be kept", async () => {
    const made = await auth(request(app).post("/api/upload")).attach(
      "files",
      upload("base.stl", Buffer.from("solid b\nendsolid b\n")),
    );
    const id = made.body.prints[0].id as string;
    const { gltf, bin } = cubeGltf({ imageUri: "base.png" });
    const res = await auth(request(app).post(`/api/print/${id}/files`))
      .attach("files", upload("lamp.gltf ", gltf))
      .attach("files", upload("scene.bin", bin))
      .attach("files", upload("base.png", await png()));
    expect(res.status).toBe(200);
    expect(res.body.results[0]).toMatchObject({ name: "lamp.gltf ", ok: true, filename: "lamp.glb", kind: "plate" });
  });

  it("packs two scenes added in one request that share a buffer and a texture, each with both", async () => {
    const made = await auth(request(app).post("/api/upload")).attach(
      "files",
      upload("base.stl", Buffer.from("solid b\nendsolid b\n")),
    );
    const id = made.body.prints[0].id as string;
    const { gltf: on, bin } = cubeGltf({ imageUri: "base.png" });
    const { gltf: off } = cubeGltf({ imageUri: "base.png" });
    const texture = await png();
    const res = await auth(request(app).post(`/api/print/${id}/files`))
      .attach("files", upload("lamp-on.gltf", on))
      .attach("files", upload("lamp-off.gltf", off))
      .attach("files", upload("scene.bin", bin))
      .attach("files", upload("base.png", texture));
    expect(res.status).toBe(200);
    expect(
      res.body.results.map((r: { name: string; ok: boolean; filename: string }) => [r.name, r.ok, r.filename]),
    ).toEqual([
      ["lamp-on.gltf", true, "lamp-on.glb"],
      ["lamp-off.gltf", true, "lamp-off.glb"],
      ["scene.bin", true, "lamp-on.glb"],
      ["base.png", true, "lamp-on.glb"],
    ]);
    const print = await prisma.print.findUniqueOrThrow({ where: { id }, include: { plates: true, files: true } });
    expect(print.plates.map((plate) => plate.filename).toSorted()).toEqual(["base.stl", "lamp-off.glb", "lamp-on.glb"]);
    // In both scenes, so not kept beside them as well.
    expect(print.files.filter((file) => file.role === "SUPPORTING")).toEqual([]);
    // Each stored scene holds the texture itself, not only the first: the answers name the first alone.
    for (const plate of print.plates.filter((one) => one.filename.endsWith(".glb"))) {
      const { json, bin: packed } = readGlb(fs.readFileSync(path.join(STORAGE, plate.storagePath)));
      expect(json.images).toEqual([{ bufferView: expect.any(Number), mimeType: "image/png" }]);
      const view = json.bufferViews[json.images[0].bufferView];
      expect(packed.subarray(view.byteOffset, view.byteOffset + view.byteLength).equals(texture)).toBe(true);
      // And the geometry: the shared buffer first in each, whole.
      expect(packed.subarray(0, bin.length).equals(bin)).toBe(true);
    }
  });

  it("makes one model with a .glb plate from a .gltf uploaded with its files", async () => {
    const { gltf, bin } = cubeGltf();
    const res = await auth(request(app).post("/api/upload"))
      .field("mode", "multiplate")
      .attach("files", upload("scene.gltf", gltf))
      .attach("files", upload("scene.bin", bin))
      .attach("files", upload("base.png", await png()))
      .attach("files", upload("license.txt", Buffer.from("CC-BY-4.0")));
    expect(res.status).toBe(200);
    expect(res.body.prints).toHaveLength(1);
    const print = await prisma.print.findUniqueOrThrow({
      where: { id: res.body.prints[0].id },
      include: { plates: true, files: true },
    });
    expect(print.plates.map((p) => p.filename)).toEqual(["scene.glb"]);
    // Kept apart from the LICENSE.txt Thingport writes beside the model's files.
    expect(print.files.filter((f) => f.role === "SUPPORTING").map((f) => f.filename)).toEqual([
      "LICENSE (original).txt",
    ]);

    const file = await auth(request(app).get(`/api${res.body.prints[0].plates[0].url}`))
      .buffer(true)
      .parse((stream, done) => {
        const chunks: Buffer[] = [];
        stream.on("data", (chunk: Buffer) => chunks.push(chunk));
        stream.on("end", () => done(null, Buffer.concat(chunks)));
      });
    expect(file.status).toBe(200);
    const { json } = readGlb(file.body as Buffer);
    expect(json.images).toEqual([{ bufferView: 3, mimeType: "image/png" }]);
  });

  it("fails the upload, saying what's missing, when the .bin was left behind", async () => {
    const { gltf } = cubeGltf();
    const before = await prisma.print.count({ where: { userId } });
    const res = await auth(request(app).post("/api/upload")).attach("files", upload("scene.gltf", gltf));
    expect(res.status).toBe(400);
    expect(res.body.detail).toContain("scene.gltf needs scene.bin");
    expect(await prisma.print.count({ where: { userId } })).toBe(before);
  });

  it("consumes a downloaded glTF folder as one model, its texture folder with it", async () => {
    const dir = fs.mkdtempSync(path.join(tmp, "consume-"));
    const put = (rel: string, data: Buffer) => {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), data);
    };
    const { gltf, bin } = cubeGltf();
    put("Laptop/scene.gltf", gltf);
    put("Laptop/scene.bin", bin);
    put("Laptop/textures/base.png", await png());
    put("Laptop/license.txt", Buffer.from("CC-BY-4.0"));
    await setConsumeSettings({ userId, mode: "folder" });

    const summary = await consumeFolder(dir);
    expect(summary).toMatchObject({ models: 1, failed: [] });
    const [laptop] = await prisma.print.findMany({
      where: { userId, name: "Laptop" },
      include: { plates: true, files: true, previewImages: true },
    });
    expect(laptop.plates.map((p) => p.filename)).toEqual(["scene.glb"]);
    expect(laptop.files.filter((f) => f.role === "SUPPORTING").map((f) => f.filename)).toEqual([
      "LICENSE (original).txt",
    ]);
    // The texture is in the .glb, not the gallery.
    expect(laptop.previewImages).toHaveLength(0);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("packs a scene changed after a stopped run with the buffer that run saved, unchanged since", async () => {
    const dir = fs.mkdtempSync(path.join(tmp, "consume-"));
    const when = new Date(Math.floor(Date.now() / 1000) * 1000);
    const put = (rel: string, data: Buffer) => {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), data);
      fs.utimesSync(path.join(dir, rel), when, when);
    };
    const { json, gltf, bin } = cubeGltf();
    put("Bench/scene.gltf", gltf);
    put("Bench/scene.bin", bin);
    put("Bench/textures/base.png", await png());
    await setConsumeSettings({ userId, mode: "folder" });
    expect(await consumeFolder(dir)).toMatchObject({ models: 1, failed: [] });
    // As a stop before the run removed its buffer leaves it, and the scene changed since: packed again, whole.
    put("Bench/scene.bin", bin);
    put("Bench/textures/base.png", await png());
    put("Bench/scene.gltf", Buffer.from(JSON.stringify({ ...json, asset: { version: "2.0", generator: "edited" } })));

    expect(await consumeFolder(dir)).toMatchObject({ models: 1, failed: [] });
    const benches = await prisma.print.findMany({
      where: { userId, name: { startsWith: "Bench" } },
      include: { plates: true },
    });
    expect(benches.flatMap((bench) => bench.plates.map((plate) => plate.filename))).toEqual(["scene.glb", "scene.glb"]);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("doesn't make the textures models of their own in one-model-per-file mode", async () => {
    const dir = fs.mkdtempSync(path.join(tmp, "consume-"));
    const { gltf, bin } = cubeGltf();
    fs.mkdirSync(path.join(dir, "Desk/textures"), { recursive: true });
    fs.writeFileSync(path.join(dir, "Desk/scene.gltf"), gltf);
    fs.writeFileSync(path.join(dir, "Desk/scene.bin"), bin);
    fs.writeFileSync(path.join(dir, "Desk/textures/base.png"), await png());
    await setConsumeSettings({ userId, mode: "separate" });

    const summary = await consumeFolder(dir);
    expect(summary).toMatchObject({ models: 1, failed: [] });
    const created = await prisma.print.findMany({
      where: { id: { in: summary!.printIds } },
      include: { plates: true },
    });
    expect(created.map((p) => p.plates.map((plate) => plate.filename))).toEqual([["scene.glb"]]);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("gives a .bin two scenes share to both, follows ../, and leaves another folder's files alone", async () => {
    const dir = fs.mkdtempSync(path.join(tmp, "consume-"));
    const put = (rel: string, data: Buffer | string) => {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), data);
    };
    const lamp = cubeGltf({ binUri: "lamp.bin", imageUri: "lamp.png" });
    put("Lamp/on.gltf", lamp.gltf);
    put("Lamp/off.gltf", lamp.gltf);
    put("Lamp/lamp.bin", lamp.bin);
    put("Lamp/lamp.png", await png());
    // Its .bin one folder up; its texture missing, though a file of that name sits in another model's folder.
    const shelf = cubeGltf({ binUri: "../shared.bin", imageUri: "base.png" });
    put("Shelf/Top/top.gltf", shelf.gltf);
    put("Shelf/shared.bin", shelf.bin);
    put("Desk/desk.stl", "solid d endsolid d\n");
    put("Desk/base.png", await png());
    await setConsumeSettings({ userId, mode: "folder" });

    const summary = await consumeFolder(dir);
    expect(summary).toMatchObject({ models: 3, failed: [] });
    const created = await prisma.print.findMany({
      where: { id: { in: summary!.printIds } },
      include: { plates: true, previewImages: true },
    });
    const byName = Object.fromEntries(created.map((p) => [p.name, p]));
    expect(byName.Lamp.plates.map((p) => p.filename).toSorted()).toEqual(["off.glb", "on.glb"]);
    expect(byName.Lamp.previewImages).toHaveLength(0);
    expect(byName.Top.plates.map((p) => p.filename)).toEqual(["top.glb"]);
    expect(byName.Desk.previewImages).toHaveLength(1);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("sets a failed scene aside with the files it shares, once, while the scene that went in keeps them", async () => {
    const dir = fs.mkdtempSync(path.join(tmp, "consume-"));
    const put = (rel: string, data: Buffer | string) => {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), data);
    };
    // One of two scenes sharing a .bin and a texture fails; both of two others do.
    const lamp = cubeGltf({ binUri: "lamp.bin", imageUri: "lamp.png" });
    put("Lamp/on.gltf", lamp.gltf);
    put("Lamp/off.gltf", lamp.gltf);
    put("Lamp/lamp.bin", lamp.bin);
    put("Lamp/lamp.png", await png());
    const shelf = cubeGltf({ binUri: "shelf.bin", imageUri: "tex/shelf.png" });
    put("Shelf/left.gltf", shelf.gltf);
    put("Shelf/right.gltf", shelf.gltf);
    put("Shelf/shelf.bin", shelf.bin);
    put("Shelf/tex/shelf.png", await png());
    await setConsumeSettings({ userId, mode: "separate" });

    failingPlates.add("off.glb").add("left.glb").add("right.glb");
    let summary;
    try {
      summary = await consumeFolder(dir);
    } finally {
      failingPlates.clear();
    }

    expect(summary).toMatchObject({ models: 1 });
    expect(summary!.failed.toSorted()).toEqual([
      "Lamp/lamp.bin",
      "Lamp/lamp.png",
      "Lamp/off.gltf",
      "Shelf/left.gltf",
      "Shelf/right.gltf",
      "Shelf/shelf.bin",
      "Shelf/tex/shelf.png",
    ]);
    const aside = path.join(dir, NOT_IMPORTED_DIR);
    expect(fs.readdirSync(path.join(aside, "Lamp")).toSorted()).toEqual(["lamp.bin", "lamp.png", "off.gltf"]);
    expect(fs.readdirSync(path.join(aside, "Shelf")).toSorted()).toEqual([
      "left.gltf",
      "right.gltf",
      "shelf.bin",
      "tex",
    ]);
    expect(fs.readdirSync(path.join(aside, "Shelf/tex"))).toEqual(["shelf.png"]);
    expect(fs.readFileSync(path.join(aside, "Lamp/lamp.bin")).equals(lamp.bin)).toBe(true);
    // What's set aside packs as it was meant to.
    const files = ["off.gltf", "lamp.bin", "lamp.png"].map((name) => ({ name, path: path.join(aside, "Lamp", name) }));
    const repacked = await packGltfFiles(
      files,
      () => path.join(tmp, `repack-${Date.now()}.glb`),
      (_, glbPath, name) => ({ name, path: glbPath }),
    );
    expect(repacked.packed.map((file) => file.name).toSorted()).toEqual(["lamp.bin", "lamp.png", "off.gltf"]);
    // Nothing else is left behind to be taken in again.
    expect(fs.readdirSync(dir)).toEqual([NOT_IMPORTED_DIR]);
  });

  it("keeps the files a scene whose save hasn't settled shares with one that went in, for the next run", async () => {
    const dir = fs.mkdtempSync(path.join(tmp, "consume-"));
    const put = (rel: string, data: Buffer | string) => {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), data);
    };
    const lamp = cubeGltf({ binUri: "lamp.bin", imageUri: "lamp.png" });
    put("Lamp/on.gltf", lamp.gltf);
    put("Lamp/off.gltf", lamp.gltf);
    put("Lamp/lamp.bin", lamp.bin);
    put("Lamp/lamp.png", await png());
    await setConsumeSettings({ userId, mode: "separate" });

    // Off's create fails, and its operation reads as still running: its outcome isn't known yet.
    failingPlates.add("off.glb");
    const findUnique = prisma.modelOperation.findUnique;
    const running = vi.spyOn(prisma.modelOperation, "findUnique").mockImplementation(((...args: unknown[]) => {
      const caller = (new Error().stack ?? "").split("\n").find((line) => line.includes("/src/")) ?? "";
      if (caller.includes("createOutcome")) return Promise.resolve({ status: "RUNNING", printId: null });
      return Reflect.apply(findUnique, prisma.modelOperation, args);
    }) as never);
    try {
      expect(await consumeFolder(dir)).toMatchObject({ models: 1, failed: [], kept: 1 });
    } finally {
      failingPlates.clear();
      running.mockRestore();
    }
    expect(fs.readdirSync(path.join(dir, "Lamp")).toSorted()).toEqual(["lamp.bin", "lamp.png", "off.gltf"]);

    expect(await consumeFolder(dir)).toMatchObject({ models: 1, failed: [], kept: 0 });
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("sets a .gltf it can't pack aside with the files it points at, copying one a packed scene uses", async () => {
    const dir = fs.mkdtempSync(path.join(tmp, "consume-"));
    const put = (rel: string, data: Buffer | string) => {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), data);
    };
    // Two scenes share a wall texture; one's .bin is cut short, so it can't be packed.
    const ok = cubeGltf({ binUri: "ok.bin", imageUri: "wall.png" });
    const bad = cubeGltf({ binUri: "bad.bin", imageUri: "wall.png" });
    put("Room/ok.gltf", ok.gltf);
    put("Room/ok.bin", ok.bin);
    put("Room/bad.gltf", bad.gltf);
    put("Room/bad.bin", bad.bin.subarray(0, 8));
    put("Room/wall.png", await png());
    put("Room/readme.txt", "notes");
    await setConsumeSettings({ userId, mode: "folder" });

    const summary = await consumeFolder(dir);
    expect(summary).toMatchObject({ models: 1 });
    expect(summary!.failed.toSorted()).toEqual(["Room/bad.bin", "Room/bad.gltf", "Room/wall.png"]);
    const [room] = await prisma.print.findMany({
      where: { id: { in: summary!.printIds } },
      include: { plates: true, files: true, previewImages: true },
    });
    expect(room.plates.map((p) => p.filename)).toEqual(["ok.glb"]);
    expect(room.files.filter((f) => f.role === "SUPPORTING").map((f) => f.filename)).toEqual(["readme.txt"]);
    // The texture went in the .glb, not the gallery; the broken scene's files didn't attach to the room.
    expect(room.previewImages).toHaveLength(0);
    const aside = path.join(dir, NOT_IMPORTED_DIR, "Room");
    expect(fs.readdirSync(aside).toSorted()).toEqual(["bad.bin", "bad.gltf", "wall.png"]);
    expect(fs.readdirSync(dir)).toEqual([NOT_IMPORTED_DIR]);
  });

  it("doesn't make the textures of a .gltf it can't pack models of their own", async () => {
    const dir = fs.mkdtempSync(path.join(tmp, "consume-"));
    const { gltf, bin } = cubeGltf();
    fs.mkdirSync(path.join(dir, "Desk/textures"), { recursive: true });
    fs.writeFileSync(path.join(dir, "Desk/scene.gltf"), gltf);
    fs.writeFileSync(path.join(dir, "Desk/scene.bin"), bin.subarray(0, 8));
    fs.writeFileSync(path.join(dir, "Desk/textures/base.png"), await png());
    fs.writeFileSync(path.join(dir, "Desk/clip.stl"), "solid c endsolid c\n");
    await setConsumeSettings({ userId, mode: "separate" });

    const summary = await consumeFolder(dir);
    expect(summary).toMatchObject({ models: 1 });
    expect(summary!.failed.toSorted()).toEqual(["Desk/scene.bin", "Desk/scene.gltf", "Desk/textures/base.png"]);
    const created = await prisma.print.findMany({
      where: { id: { in: summary!.printIds } },
      include: { plates: true },
    });
    expect(created.map((p) => p.plates.map((plate) => plate.filename))).toEqual([["clip.stl"]]);
    expect(fs.existsSync(path.join(dir, NOT_IMPORTED_DIR, "Desk/textures/base.png"))).toBe(true);
  });

  it("sets a .gltf it can't pack aside and imports the rest as usual", async () => {
    const dir = fs.mkdtempSync(path.join(tmp, "consume-"));
    const { gltf } = cubeGltf();
    fs.mkdirSync(path.join(dir, "Broken"), { recursive: true });
    fs.writeFileSync(path.join(dir, "Broken/scene.gltf"), gltf);
    fs.writeFileSync(path.join(dir, "Broken/clip.stl"), "solid c endsolid c\n");
    await setConsumeSettings({ userId, mode: "separate" });

    const summary = await consumeFolder(dir);
    expect(summary).toMatchObject({ models: 1, failed: ["Broken/scene.gltf"] });
    expect(fs.existsSync(path.join(dir, NOT_IMPORTED_DIR, "Broken/scene.gltf"))).toBe(true);
  });
});
