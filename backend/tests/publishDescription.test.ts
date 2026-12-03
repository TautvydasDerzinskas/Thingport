import { describe, expect, it } from "vitest";
import {
  descriptionHtml,
  descriptionHtmlWithin,
  descriptionText,
  htmlTextLength,
} from "../src/services/publish/description";

// A model's Markdown description as the HTML a site's editor takes, or as the plain text a site without one does.

describe("a description to publish", () => {
  it("keeps a character reference in a link's address as one, and an autolink's literal", () => {
    expect(descriptionHtml("[parts](https://example.com/?a=1&amp;b=2)")).toBe(
      '<p><a href="https://example.com/?a=1&amp;b=2">parts</a></p>',
    );
    expect(descriptionHtml("![part](https://example.com/p.png?a=1&amp;b=2)")).toBe(
      '<p><img src="https://example.com/p.png?a=1&amp;b=2" alt="part"></p>',
    );
    expect(descriptionHtml("<https://example.com/?a=1&amp;b=2>")).toBe(
      '<p><a href="https://example.com/?a=1&amp;amp;b=2">https://example.com/?a=1&amp;amp;b=2</a></p>',
    );
    expect(descriptionHtml("[raw](https://example.com/?a=1&b=2)")).toBe(
      '<p><a href="https://example.com/?a=1&amp;b=2">raw</a></p>',
    );
    // A picture's alt text as plain words, its references kept.
    expect(descriptionHtml("![A &amp; B **bold**](https://example.com/p.png)")).toBe(
      '<p><img src="https://example.com/p.png" alt="A &amp; B bold"></p>',
    );
  });

  it("leaves out raw HTML, links that aren't web or mail addresses, and pictures off the open web", () => {
    expect(descriptionHtml('A <script>x</script> [run](javascript:alert(1)) [mail](mailto:a@b.c) "quoted"')).toBe(
      '<p>A x run <a href="mailto:a@b.c">mail</a> &quot;quoted&quot;</p>',
    );
    expect(descriptionHtml("[enc](javascript&#58;alert(1))")).toBe("<p>enc</p>");
    expect(descriptionHtml("![own](/api/preview-image/1/file.jpg)")).toBe("<p></p>");
  });

  it("brings no live markup from inside raw HTML it leaves out", () => {
    expect(descriptionHtml("A <code><img/src=x onerror=alert(1)></code>")).toBe(
      "<p>A &lt;img/src=x onerror=alert(1)&gt;</p>",
    );
    expect(descriptionHtml("A <pre><img/src=x onerror=alert(1)></pre> and **bold**")).toBe(
      "<p>A &lt;img/src=x onerror=alert(1)&gt; and <strong>bold</strong></p>",
    );
    expect(descriptionHtml("`<img src=x>` & 1 < 2")).toBe("<p><code>&lt;img src=x&gt;</code> &amp; 1 &lt; 2</p>");
    expect(descriptionHtml('![<b>x</b> "q" <img src=x onerror=alert(1)>](https://example.com/p.png)')).toBe(
      '<p><img src="https://example.com/p.png" alt="&lt;b&gt;x&lt;/b&gt; &quot;q&quot; &lt;img src=x onerror=alert(1)&gt;"></p>',
    );
    // A character reference written in the text stays one: it reads "A & B", not "A &amp; B".
    expect(descriptionHtml("A &amp; B &lt;img&gt; &#38;")).toBe("<p>A &amp; B &lt;img&gt; &amp;</p>");
    // Not inside raw HTML, which is shown as it was written.
    expect(descriptionHtml("<code>a &amp; b</code>")).toBe("<p>a &amp;amp; b</p>");
  });

  it("writes it as plain text for a site that takes no markup: its words, its lists' marks, its links' addresses", () => {
    const markdown = [
      "# Coin",
      "A **shopping-cart** coin, *tiny* and `M3`.",
      "- fits carts\n- [ ] painted\n- [x] tested",
      "1. Print\n2. Use",
      // Another list, as its marks differ; a task's box after its number.
      "1) [x] tested\n2) [ ] painted",
      "| Part | Qty |\n| --- | --- |\n| Coin | 1 |",
      "> Quoted &amp; kept",
      "See [the guide](https://example.com/g) or <https://example.com/a>.",
      "![Photo of it](https://example.com/p.png) <b>raw</b>",
      "```\nG28\n```",
    ].join("\n\n");
    expect(descriptionText(markdown)).toBe(
      [
        "Coin",
        "A shopping-cart coin, tiny and M3.",
        "• fits carts\n[ ] painted\n[x] tested",
        "1. Print\n2. Use",
        "1. [x] tested\n2. [ ] painted",
        "Part | Qty\nCoin | 1",
        "Quoted & kept",
        "See the guide (https://example.com/g) or https://example.com/a.",
        "Photo of it raw",
        "G28",
      ].join("\n\n"),
    );
    expect(descriptionText("Line one\nline two")).toBe("Line one\nline two");
    // An autolink as written; another link's destination read as an address.
    expect(descriptionText("<https://example.com/?a=1&amp;b=2>")).toBe("https://example.com/?a=1&amp;b=2");
    expect(descriptionText("[parts](https://example.com/?a=1&amp;b=2)")).toBe("parts (https://example.com/?a=1&b=2)");
    // A link to no web or mail address keeps only its words.
    expect(descriptionText("[js](javascript:alert(1)) and A &lt;b&gt;")).toBe("js and A <b>");
    // Every named reference, as the model page shows it; one that isn't one, or isn't ended, as written.
    expect(descriptionText("Copyright &copy; 20&deg; caf&eacute; &notanentity; &copy x &amp;amp;")).toBe(
      "Copyright © 20° café &notanentity; &copy x &amp;",
    );
    // Code as it was written, references in it too.
    expect(descriptionText("Run `a<b &lt; c`:\n\n```\nx &lt; y &amp;\n```")).toBe("Run a<b &lt; c:\n\nx &lt; y &amp;");
    // A code block's blank lines and spaces are part of it; the paragraphs round it still one blank line apart.
    expect(descriptionText("Before\n\n\n\n```py\ns = '''a\n\n\n\nb'''\nt = 1  \nu = 2\n```\n\nAfter")).toBe(
      "Before\n\ns = '''a\n\n\n\nb'''\nt = 1  \nu = 2\n\nAfter",
    );
    // Its edges too: the first line's indent where it starts the description or a list item (less the item's own),
    // the last line's spaces.
    expect(descriptionText("```\n    first()\n    second()  \n```")).toBe("    first()\n    second()  ");
    expect(descriptionText("- ```\n    first()  \n  ```\n- b")).toBe("•   first()  \n• b");
    // A nested list on lines of its own, under its item's words.
    expect(descriptionText("- parent\n  - child\n- sibling")).toBe("• parent\n  • child\n• sibling");
    // A reference reading as the mark a code block is held by while the text is tidied is left out.
    expect(descriptionText("a &#xE000;0&#xE000; b\n\n```\nx\n```")).toBe("a 0 b\n\nx");
    // A numeric reference read once: "&#38;copy;" is the text "&copy;", "&#38;#38;" the text "&#38;".
    expect(descriptionText("&#38;copy; &#38;#38; &#x26;amp; a &#169; b")).toBe("&copy; &#38; &amp; a © b");
    // A picture's alt text without its Markdown, its references read.
    expect(descriptionText("![**Coin** &amp; *x*](https://example.com/p.png)")).toBe("Coin & x");
    // Raw HTML's text as it was written, as the HTML version shows it.
    expect(descriptionText("A <code>a &amp; b</code>")).toBe("A a &amp; b");
    expect(descriptionText("  ")).toBe("");
  });

  it("counts HTML's text as a browser reads it, a character reference as what HTML reads it as", () => {
    expect(
      htmlTextLength('<p>Tom &amp; Jerry&#39;s <strong>day</strong> <img src="https://e.com/p.png" alt="x"></p>'),
    ).toBe(18);
    expect(htmlTextLength("<p>a\u{1F600}</p>")).toBe(3);
    // One HTML doesn't know stays as written.
    expect(htmlTextLength("<p>&bogus; &copy &#x1F600;</p>")).toBe(12);
  });

  it("holds a description to a length of text: whole blocks, then the next one's words that fit", () => {
    const text = "A **coin**.\n\nSecond paragraph is longer here.";
    expect(descriptionHtmlWithin(text, 1000)).toBe(descriptionHtml(text));
    expect(descriptionHtmlWithin(text, 20)).toBe("<p>A <strong>coin</strong>.</p>\n<p>Second…</p>");
    // A tag inside a word leaves it whole.
    expect(descriptionHtmlWithin("**M**3 screws and washers for mounting", 20)).toBe("<p>M3 screws and…</p>");
    // A list goes on as plain words.
    expect(descriptionHtmlWithin("Intro.\n\n- one\n- two\n- three", 16)).toBe("<p>Intro.</p>\n<p>one two…</p>");
    // A word longer than the room is cut where the room ends.
    expect(descriptionHtmlWithin("Supercalifragilistic", 6)).toBe("<p>Super…</p>");
    expect(descriptionHtmlWithin("Long words", 1)).toBe("");
  });

  it("keeps the text it cuts escaped, and counts a character reference as what HTML reads it as", () => {
    const held = descriptionHtmlWithin('Tom & Jerry\'s "big" day out', 20);
    expect(held).toBe("<p>Tom &amp; Jerry&#39;s &quot;big&quot;…</p>");
    expect(htmlTextLength(held)).toBe(20);
    // A reference HTML doesn't know is as long as it's written, and stays text.
    const unknown = descriptionHtmlWithin("&bogus; ".repeat(150), 1000);
    expect(unknown.startsWith("<p>&amp;bogus; &amp;bogus;")).toBe(true);
    expect(unknown.endsWith("&amp;bogus;…</p>")).toBe(true);
    expect(htmlTextLength(unknown)).toBe(1000);
    expect(descriptionHtmlWithin("A <code><img/src=x onerror=alert(1)></code> and more words", 20)).toBe(
      "<p>A &lt;img/src=x…</p>",
    );
  });
});
