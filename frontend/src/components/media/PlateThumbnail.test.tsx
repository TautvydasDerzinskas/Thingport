import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Plate } from "../../api/prints";
import PlateThumbnail from "./PlateThumbnail";

vi.mock("./ModelViewer/ModelSnapshot", () => ({
  ModelSnapshot: ({ plateId }: { plateId?: string }) => <i>{plateId ? `saved as ${plateId}'s` : "only shown"}</i>,
}));

const plate = (url: string): Plate => ({
  id: "p1",
  print_id: "m1",
  filename: "hull.stl",
  position: 0,
  mime: "model/stl",
  size: 1,
  url,
  caps: { preview3d: true, openInSlicer: true, openInStudio: true, customize: false },
});

describe("PlateThumbnail", () => {
  it("saves the picture it draws in the app, and never from a share link's page", () => {
    const html = (url: string) => renderToStaticMarkup(<PlateThumbnail plate={plate(url)} />);
    expect(html("/print/m1/plate/p1/file/hull.stl")).toContain("saved as p1");
    expect(html("/s/key/plate/p1/file/hull.stl")).toContain("only shown");
  });
});
