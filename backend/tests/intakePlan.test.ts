import { describe, expect, it } from "vitest";
import { couldSplit, defaultMode, folderInModel, planIntake, roleCounts } from "../src/intake/plan";
import { numberedPath } from "../src/intake/upload";

const shape4 = ["Frog/frog.stl", "Frog/docs/guide.pdf", "Frog/photos/a.jpg", "Vase/vase.stl"];
const shape4b = ["Model/STL/body.stl", "Model/STL/lid.stl", "Model/Images/photo.jpg", "Model/readme.pdf"];

const shown = (paths: string[], mode: "one" | "folder" | "files") => {
  const plan = planIntake(paths, mode);
  return {
    models: plan.models.map((model) => [model.name, model.category.join("/"), model.files]),
    skipped: plan.skipped,
  };
};

describe("the intake planner", () => {
  it("makes one model of every file when one stands alone, under the folder they all share", () => {
    const plan = planIntake(["Design/a.stl", "Design/docs/b.pdf", "__MACOSX/._a.stl"], "one");
    expect(plan.models).toEqual([
      { name: null, category: [], root: "Design", files: ["Design/a.stl", "Design/docs/b.pdf"] },
    ]);
    expect(folderInModel("Design/docs/b.pdf", plan.models[0])).toBe("docs");
    expect(folderInModel("Design/a.stl", plan.models[0])).toBeNull();
  });

  it("makes no model of files none of which stands alone, and names them all", () => {
    expect(shown(["Manual.pdf", "photo.png", ".DS_Store"], "one")).toEqual({
      models: [],
      skipped: ["Manual.pdf", "photo.png"],
    });
  });

  it("makes a model of each folder with a file that stands alone, its folders without one joining it", () => {
    expect(shown(shape4, "folder")).toEqual({
      models: [
        ["Frog", "", ["Frog/frog.stl", "Frog/docs/guide.pdf", "Frog/photos/a.jpg"]],
        ["Vase", "", ["Vase/vase.stl"]],
      ],
      skipped: [],
    });
  });

  it("never joins folders side by side, and puts a model under the folders above it", () => {
    expect(shown(shape4b, "folder")).toEqual({
      models: [["STL", "Model", ["Model/STL/body.stl", "Model/STL/lid.stl"]]],
      skipped: ["Model/Images/photo.jpg", "Model/readme.pdf"],
    });
  });

  it("keeps a folder inside a model's folder that has a file of its own apart, as its own model", () => {
    expect(shown(["Frog/frog.stl", "Frog/variant/v.stl", "Frog/variant/notes.txt"], "folder").models).toEqual([
      ["Frog", "", ["Frog/frog.stl"]],
      ["variant", "Frog", ["Frog/variant/v.stl", "Frog/variant/notes.txt"]],
    ]);
  });

  it("makes a model of each file that stands alone, scripts and CAD files too, and names the rest", () => {
    expect(shown(["Frog.stl", "Assembly.pdf", "box.scad", "parts/Bracket.f3d", "Tower.gcode"], "files")).toEqual({
      models: [
        ["Frog", "", ["Frog.stl"]],
        ["box", "", ["box.scad"]],
        ["Bracket", "parts", ["parts/Bracket.f3d"]],
        ["Tower", "", ["Tower.gcode"]],
      ],
      skipped: ["Assembly.pdf"],
    });
  });

  it("gives a .gltf's model the parts and pictures beside it, where it's the only scene there", () => {
    expect(shown(["scene.gltf", "scene.bin", "textures/wood.png", "Bracket.stl"], "files").models).toEqual([
      ["scene", "", ["scene.gltf", "scene.bin", "textures/wood.png"]],
      ["Bracket", "", ["Bracket.stl"]],
    ]);
    // Two scenes in one folder: a part goes to the scene whose name it shares, and one shared by both to neither.
    expect(shown(["a.gltf", "b.gltf", "a.bin", "b.bin", "wood.png"], "files")).toEqual({
      models: [
        ["a", "", ["a.gltf", "a.bin"]],
        ["b", "", ["b.gltf", "b.bin"]],
      ],
      skipped: ["wood.png"],
    });
  });

  it("numbers a second file of one name before its first dot, so its kind is read as before", () => {
    expect(numberedPath("Kit/body.stl", 2)).toBe("Kit/body (2).stl");
    expect(numberedPath("job.gcode.3mf", 2)).toBe("job (2).gcode.3mf");
    expect(numberedPath("parts.tar.gz", 3)).toBe("parts (3).tar.gz");
    expect(numberedPath("LICENSE", 2)).toBe("LICENSE (2)");
  });

  it("counts a scene as a plate beside a mesh or a laser file, as its packed .glb is", () => {
    expect(roleCounts(["scene.gltf", "scene.bin", "Bracket.stl"])).toEqual({ plates: 2, supporting: 0, pictures: 0 });
    expect(roleCounts(["scene.gltf", "scene.bin", "cut.svg"])).toEqual({ plates: 1, supporting: 1, pictures: 0 });
  });

  it("knows a .gltf by its name as it's kept, though the zip gave it a trailing space", () => {
    expect(shown(["scene.gltf ", "scene.bin"], "files")).toEqual({
      models: [["scene", "", ["scene.gltf ", "scene.bin"]]],
      skipped: [],
    });
  });

  it("gives each scene the parts of its own folder, where another scene sits in a folder inside it", () => {
    expect(shown(["main.gltf", "main.bin", "variants/alt.gltf", "variants/alt.bin"], "files").models).toEqual([
      ["main", "", ["main.gltf", "main.bin"]],
      ["alt", "variants", ["variants/alt.gltf", "variants/alt.bin"]],
    ]);
  });

  it("proposes a model per folder only when two folders each hold a file that stands alone (D4-C)", () => {
    expect(defaultMode(shape4)).toBe("folder");
    expect(defaultMode(shape4b)).toBe("one");
    expect(defaultMode(["Lid.stl", "Base.3mf"])).toBe("one");
    expect(defaultMode(["a/x.pdf", "b/y.pdf"])).toBe("one");
  });

  it("asks only when two or more files could each be a model (D4-D)", () => {
    expect(couldSplit(["Benchy.stl", "Assembly.pdf", "photo.png"])).toBe(false);
    expect(couldSplit(["Lid.stl", "Base.3mf"])).toBe(true);
    expect(couldSplit(["box.scad", "__MACOSX/._box.scad"])).toBe(false);
    // One file listed twice, as "part.stl" and "./part.stl" are once normalized, is still one.
    expect(couldSplit(["part.stl", "part.stl"])).toBe(false);
  });
});
