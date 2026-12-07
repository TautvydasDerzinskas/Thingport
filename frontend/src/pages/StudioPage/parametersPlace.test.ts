import { describe, expect, it } from "vitest";
import { parametersAcross } from "./parametersPlace";

describe("parametersAcross", () => {
  it("makes an open floating panel the tab shown on a narrow view", () => {
    expect(parametersAcross(false, { open: true, rightTab: "properties", panelOpen: false })).toEqual({
      open: false,
      rightTab: "parameters",
      panelOpen: true,
    });
  });

  it("floats the tab open on a wide view, with the right panel back on Properties", () => {
    expect(parametersAcross(true, { open: false, rightTab: "parameters", panelOpen: true })).toEqual({
      open: true,
      rightTab: "properties",
      panelOpen: true,
    });
  });

  it("keeps a closed panel closed either way", () => {
    // A tab left in the store from before doesn't open it on the narrow view.
    expect(parametersAcross(false, { open: false, rightTab: "parameters", panelOpen: true })).toEqual({
      open: false,
      rightTab: "properties",
      panelOpen: true,
    });
    expect(parametersAcross(true, { open: false, rightTab: "print", panelOpen: true })).toEqual({
      open: false,
      rightTab: "print",
      panelOpen: true,
    });
    // Its tab chosen in a folded right panel isn't shown, so it doesn't float open.
    expect(parametersAcross(true, { open: false, rightTab: "parameters", panelOpen: false })).toMatchObject({
      open: false,
    });
  });
});
