import type { TFunction } from "i18next";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@mui/material/styles";
import { describe, expect, it, vi } from "vitest";
import type { ContentKind, Print } from "../../api/prints";
import { buildTheme } from "../../theme";
import { renderPreviewContent } from "./renderPreviewContent";

vi.mock("../../hooks/useCardPreview", () => ({ useCardPreview: () => ["images"] }));
vi.mock("./SlicerPicture", () => ({ default: ({ src }: { src: string }) => <i data-slicer={src} /> }));
vi.mock("./ModelViewer", () => ({ default: () => null }));
vi.mock("./ModelViewer/ModelSnapshot", () => ({ ModelSnapshot: () => null }));

const t = ((key: string) => key) as unknown as TFunction;

/** A model whose one plate is `filename`, with the thumbnail its file gave it. */
const model = (filename: string, contentKind: ContentKind, gallery: number): Print => ({
  id: "m1",
  name: "Model",
  title: "Model",
  tags: [],
  created_at: "2026-12-01T00:00:00.000Z",
  thumb_url: "thumbs/plate.png",
  preview_images: Array.from({ length: gallery }, (_, at) => ({
    id: `i${at}`,
    position: at,
    url: `pictures/${at}.png`,
  })),
  plates: [
    {
      id: "p1",
      print_id: "m1",
      position: 0,
      filename,
      mime: "application/octet-stream",
      size: 1,
      url: `files/${filename}`,
      content_kind: contentKind,
    },
  ],
  supporting_file_count: 0,
  view_count: 0,
  print_count: 0,
  is_favorite: false,
});

const card = (print: Print) =>
  renderToStaticMarkup(
    <ThemeProvider theme={buildTheme("light")}>{renderPreviewContent(print, "card", "light", t)}</ThemeProvider>,
  );

describe("a card's picture of a sliced file", () => {
  it("shows the picture its slicer embedded on the render's backdrop, while the gallery has none", () => {
    expect(card(model("print.gcode", "sliced", 0))).toContain("data-slicer");
  });

  it("shows the model's own picture as a photo once its gallery has one", () => {
    expect(card(model("print.gcode", "sliced", 1))).not.toContain("data-slicer");
  });

  it("leaves a mesh's thumbnail as it was", () => {
    expect(card(model("part.stl", "mesh", 0))).not.toContain("data-slicer");
  });
});
