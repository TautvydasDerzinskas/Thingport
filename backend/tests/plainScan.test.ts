import { describe, expect, it } from "vitest";
import { MAX_CARRY, plainModelScanner } from "../src/adapter/plainScan";

describe("reading a plain 3MF's models in pieces", () => {
  it("reads a tag split between two pieces with the second", () => {
    const scan = plainModelScanner();
    scan.add('<m:color color="#ff0000"/><triangle v1="0" v2="1" ');
    scan.add('v3="2" paint_color="4"/>');
    scan.endFile();
    expect(scan.result()).toEqual({ colours: 1, painted: true });
  });

  it("reads colours and painting in either quotes, as XML quotes an attribute", () => {
    const scan = plainModelScanner();
    scan.add(
      `<m:color color='#ff0000'/><base name='Blue' displaycolor='#0000FF'/><triangle v1="0" v2="1" v3="2" paint_color='4'/>`,
    );
    scan.endFile();
    expect(scan.result()).toEqual({ colours: 2, painted: true });
  });

  it("reads colours and painting from attributes alone, not from the text of another's value", () => {
    const scan = plainModelScanner();
    scan.add(
      `<base name="White displaycolor='#FFFFFF'" displaycolor="#FF0000"/><base name='displaycolor="#FFFFFF"' displaycolor='#00FF00'/>` +
        `<m:color note="color='#FFFFFF'" color="#0000FF"/><base name="a>b" displaycolor="#00FFFF"/>`,
    );
    // Each triangle's note names painting, but none is painted.
    scan.add(
      `<triangle v1="0" v2="1" v3="2" note="paint_color='4'"/><triangle v1="0" v2="1" v3="2" x:paint_color="4"/>`,
    );
    scan.endFile();
    expect(scan.result()).toEqual({ colours: 4, painted: false });
  });

  it("reads a tag split at a > in a quoted value whole, wherever the pieces split", () => {
    const text =
      `<base displaycolor="#FF0000"/><base displaycolor="#00FF00" name="a>b"/>` +
      `<triangle v1="0" v2="1" v3="2" note="x>y" paint_color="4"/>`;
    for (let at = 0; at <= text.length; at++) {
      const scan = plainModelScanner();
      scan.add(text.slice(0, at));
      scan.add(text.slice(at));
      scan.endFile();
      expect([at, scan.result()]).toEqual([at, { colours: 2, painted: true }]);
    }
  });

  it("reads a tag that never ends once, rather than again with every piece", { timeout: 5000 }, () => {
    const scan = plainModelScanner();
    // 64 MiB of a comment with no end, in 64 KiB pieces: read again with each, that's terabytes of searching.
    const piece = "x".repeat(64 * 1024);
    scan.add('<triangle v1="0" v2="1" v3="2"/><!-- ');
    for (let i = 0; i < 1024; i++) scan.add(piece);
    scan.add(' --><triangle v1="0" v2="1" v3="2" paint_color="8"/>');
    scan.endFile();
    // One plain triangle and one painted: not every triangle is painted.
    expect(scan.result()).toEqual({ colours: 0, painted: false });
  });

  it("still counts a triangle too long to keep, by its start", () => {
    const scan = plainModelScanner();
    scan.add('<triangle v1="0" v2="1" v3="2" paint_color="4"/><triangle v1="0" v2="1" v3="2" slic3rpe:junk="');
    scan.add("0".repeat(MAX_CARRY + 1));
    scan.add('"/>');
    scan.endFile();
    // The long one isn't painted, so not every triangle is.
    expect(scan.result()).toEqual({ colours: 0, painted: false });
  });

  it("passes over a comment, CDATA section or instruction too long to keep up to its own end", () => {
    for (const [open, close] of [
      ["<!--", "-->"],
      ["<![CDATA[", "]]>"],
      ["<?note", "?>"],
    ]) {
      const scan = plainModelScanner();
      scan.add(`<base displaycolor="#FF0000"/>${open} `);
      // More than what's kept, then a ">" and an opener inside it, and its end split between two pieces.
      scan.add(" ".repeat(MAX_CARRY + 1024));
      scan.add(`a > b <? c <base displaycolor="#00FF00"/> ${close.slice(0, -1)}`);
      scan.add(`${close.slice(-1)}<base displaycolor="#0000FF"/>`);
      scan.endFile();
      expect([open, scan.result()]).toEqual([open, { colours: 2, painted: false }]);
    }
  });

  it("reads past a finished comment, CDATA section or instruction whatever quotes it holds", () => {
    // Or an opener of another: its text.
    for (const between of [
      "<!-- it's -->",
      "<![CDATA[it's]]>",
      "<?note it's ?>",
      "<!-- a < 'b -->",
      "<!-- <? -->",
      "<![CDATA[<!--]]>",
      "<?note <![CDATA[ ?>",
    ]) {
      const scan = plainModelScanner();
      // Then more than what's kept of blank space, in pieces: the next colour isn't taken for the rest of a tag.
      scan.add(`<base displaycolor="#FF0000"/>${between}`);
      for (let i = 0; i < 5; i++) scan.add(" ".repeat(16 * 1024));
      scan.add('<base displaycolor="#0000FF"/>');
      scan.endFile();
      expect([between, scan.result()]).toEqual([between, { colours: 2, painted: false }]);
      const whole = plainModelScanner();
      whole.add(`<base displaycolor="#FF0000"/>${between}<base displaycolor="#0000FF"/>`);
      whole.endFile();
      expect([between, whole.result()]).toEqual([between, { colours: 2, painted: false }]);
    }
  });

  it("reads no colour or triangle in a finished comment, CDATA section or instruction, in pieces as whole", () => {
    for (const [open, close] of [
      ["<!--", "-->"],
      ["<![CDATA[", "]]>"],
      ["<?note", "?>"],
    ]) {
      // A colour and an unpainted triangle inside it, beside a colour and a painted triangle outside.
      const text =
        `<base displaycolor="#FF0000"/><triangle v1="0" v2="1" v3="2" paint_color="4"/>` +
        `${open} <base displaycolor="#00FF00"/><triangle v1="0" v2="1" v3="2"/> ${close}`;
      for (const size of [text.length, 7]) {
        const scan = plainModelScanner();
        for (let at = 0; at < text.length; at += size) scan.add(text.slice(at, at + size));
        scan.endFile();
        expect([open, size, scan.result()]).toEqual([open, size, { colours: 1, painted: true }]);
      }
    }
  });

  it("reads a triangle painted with a value too long to keep as painted, in pieces as whole", () => {
    // A painted triangle's value longer than what's kept, past the pieces it arrives in, and a note naming painting in
    // one as long.
    const long = (attr: string) => `<triangle v1="0" v2="1" v3="2" ${attr}="4${"C".repeat(2 * MAX_CARRY)}"/>`;
    const read = (text: string, size: number) => {
      const scan = plainModelScanner();
      for (let at = 0; at < text.length; at += size) scan.add(text.slice(at, at + size));
      scan.endFile();
      return scan.result();
    };
    const painted = `<triangle v1="0" v2="1" v3="2" paint_color="8"/>${long("paint_color")}`;
    expect([read(painted, painted.length), read(painted, 16 * 1024)]).toEqual([
      { colours: 0, painted: true },
      { colours: 0, painted: true },
    ]);
    const noted = `<triangle v1="0" v2="1" v3="2" paint_color="8"/><triangle v1="0" v2="1" v3="2" note="paint_color='4${"C".repeat(2 * MAX_CARRY)}'"/>`;
    expect([read(noted, noted.length), read(noted, 16 * 1024)]).toEqual([
      { colours: 0, painted: false },
      { colours: 0, painted: false },
    ]);
  });
});
