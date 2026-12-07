import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RoomMark } from "./ChatAvatar";

describe("RoomMark", () => {
  it("reads out a partner's room with its host's name and address, so two hosts of one name are told apart", () => {
    const html = renderToStaticMarkup(
      <RoomMark seed="r1" isPublic host={{ name: "Makerspace", origin: "https://makerspace.example:8443" }} />,
    );
    expect(html).toContain("Makerspace (https://makerspace.example:8443)");
  });
});
