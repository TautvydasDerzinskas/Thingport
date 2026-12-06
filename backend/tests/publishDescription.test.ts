import { describe, expect, it } from "vitest";
import {
  CONVERTED_MAX,
  DescriptionTooLong,
  descriptionHtml,
  descriptionHtmlWithin,
  descriptionLength,
  descriptionLinksTooLong,
  descriptionMarkdown,
  descriptionShowsAnything,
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

  it("keeps the words of a raw HTML block as text: escaped, its paragraphs and lines apart, no script or style", () => {
    expect(descriptionHtml("<p>Print at 200°C.</p>")).toBe("<p>Print at 200°C.</p>");
    expect(descriptionHtml("<div>A &amp; B <img src=x onerror=alert(1)> &lt;b&gt;</div>")).toBe(
      "<p>A &amp; B  &lt;b&gt;</p>",
    );
    expect(descriptionHtml("<div><p>One</p><p>Two<br>lines</p><script>bad()</script><style>p{}</style></div>")).toBe(
      "<p>One</p>\n<p>Two<br>lines</p>",
    );
    expect(descriptionHtml("Intro\n\n<div>\nPrint flat.\n</div>\n\nOutro")).toBe(
      "<p>Intro</p>\n<p>Print flat.</p>\n<p>Outro</p>",
    );
    // A tag in a line of text leaves its words to the text, as before.
    expect(descriptionHtml("A <b>bold</b> word")).toBe("<p>A bold word</p>");
    // Its words count toward a length, and are cut like any block's.
    expect(htmlTextLength(descriptionHtml("<p>Print flat.</p>"))).toBe(11);
    expect(descriptionHtmlWithin("<p>One two three four</p>", 9)).toBe("<p>One two…</p>");
  });

  it("measures a description as a site counts it: as the HTML's text, the Markdown or the plain text it gets", () => {
    const text = "**ab** [x](https://e.co) <b>c</b>";
    expect(descriptionLength(text, undefined)).toBe(33);
    expect(descriptionLength(text, "markdown")).toBe(26);
    // "ab x c", and with the link's address: "ab x (https://e.co) c".
    expect(descriptionLength(text, "html")).toBe(6);
    expect(descriptionLength(text, "text")).toBe(21);
  });

  it("stops writing out a description's links once they come to more than any site takes", () => {
    // 2,000 uses of one 10,000-character address: some 20 million characters written out, from 30,000 typed.
    const huge = `${"[x][a] ".repeat(2000)}\n\n[a]: https://e.co/${"p".repeat(10_000)}`;
    expect(descriptionLength(huge, "html")).toBe(CONVERTED_MAX + 1);
    expect(descriptionLength(huge, "text")).toBe(CONVERTED_MAX + 1);
    expect(descriptionLength(huge, "markdown")).toBeLessThanOrEqual(huge.length);
    expect(() => descriptionHtml(huge)).toThrow(DescriptionTooLong);
    expect(() => descriptionText(huge)).toThrow(DescriptionTooLong);
    expect(descriptionShowsAnything(huge)).toBe(true);
    // A picture in a link counts once: 1,000 linked pictures of a 613-character address come to some 660,000.
    const linked = `${"[![p][pic]](https://e.co) ".repeat(1000)}\n\n[pic]: https://e.co/${"p".repeat(600)}`;
    expect(descriptionHtml(linked)).toContain(`<a href="https://e.co"><img src="https://e.co/${"p".repeat(600)}"`);
    expect(descriptionLength(linked, "html")).toBeLessThanOrEqual(CONVERTED_MAX);
    expect(descriptionLinksTooLong(linked)).toBe(false);
    // A link's words count with its address: 1,000 links of 50 characters to one 940-character address are 1,005,000
    // characters of HTML, though as plain text ("words (address)") they're some 994,000.
    const label = "w".repeat(50);
    const worded = `${`[${label}][a] `.repeat(1000)}\n\n[a]: https://e.co/${"p".repeat(927)}`;
    expect(descriptionLength(worded, "text")).toBeLessThanOrEqual(CONVERTED_MAX);
    expect(descriptionLength(worded, "html")).toBe(CONVERTED_MAX + 1);
    expect([descriptionLinksTooLong(worded), descriptionLinksTooLong(huge)]).toEqual([true, true]);
    // Each description starts with all the room.
    expect(descriptionLength("**ab** [x](https://e.co) <b>c</b>", "text")).toBe(21);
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
    expect(descriptionText("<p>a &#xE000;0&#xE000; b</p>\n\n```\nx\n```")).toBe("a 0 b\n\nx");
    // A numeric reference read once: "&#38;copy;" is the text "&copy;", "&#38;#38;" the text "&#38;".
    expect(descriptionText("&#38;copy; &#38;#38; &#x26;amp; a &#169; b")).toBe("&copy; &#38; &amp; a © b");
    // A picture's alt text without its Markdown, its references read.
    expect(descriptionText("![**Coin** &amp; *x*](https://example.com/p.png)")).toBe("Coin & x");
    // Raw HTML's text as it was written, as the HTML version shows it.
    expect(descriptionText("A <code>a &amp; b</code>")).toBe("A a &amp; b");
    // A break tag in a line of text breaks it.
    expect(descriptionText("Sand<br>Paint and<br />dry")).toBe("Sand\nPaint and\ndry");
    // An HTML block's words as a browser shows them, its blocks and lines apart, and no script.
    expect(descriptionText("<div>Print at 200&deg;C.</div>\n\nEnjoy.")).toBe("Print at 200°C.\n\nEnjoy.");
    expect(descriptionText("<p>Sand</p><p>Paint<br>dry</p>\n<script>alert(1)</script>")).toBe("Sand\n\nPaint\ndry");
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

  it("stays Markdown for a site that writes it, without the pictures it couldn't reach", () => {
    const text = "A **coin**.\n\n![photo](/api/print/p1/images/i1)\n\n![web](https://example.com/p.png) [link](/api/x)";
    expect(descriptionMarkdown(text)).toBe("A **coin**.\n\n![web](https://example.com/p.png) link");
    expect(descriptionMarkdown("  Plain words  ")).toBe("Plain words");
  });

  it("keeps a link's words where it leads somewhere only this instance opens", () => {
    const text =
      "[manual](/api/print/p1/files/f1), [site](https://e.com), [mail](mailto:a@b.c), [top](#setup), [**bold**](models/5)";
    expect(descriptionMarkdown(text)).toBe(
      "manual, [site](https://e.com), [mail](mailto:a@b.c), [top](#setup), **bold**",
    );
  });

  it("tells a description that shows nothing on a site from one that shows words or a picture off the web", () => {
    expect(descriptionShowsAnything('![render](/api/print/x/images/y)\n\n<img src="/api/x">')).toBe(false);
    expect(descriptionShowsAnything("![p][pic]\n\n[pic]: /api/i")).toBe(false);
    expect(descriptionShowsAnything("![render](https://example.com/p.png)")).toBe(true);
    expect(descriptionShowsAnything("![render](/api/print/x/images/y) Print flat.")).toBe(true);
    expect(descriptionShowsAnything("![render](<https://example.com/p.png>)")).toBe(true);
    // Raw HTML's words go, as text; a picture off the web in it doesn't, nor a script's words.
    expect(descriptionShowsAnything('<img src="https://example.com/p.png">')).toBe(false);
    expect(descriptionShowsAnything("<div><script>show()</script></div>")).toBe(false);
    expect(descriptionShowsAnything("<p>Print flat.</p>")).toBe(true);
    expect(descriptionShowsAnything("<div><style-guide>Print flat.</style-guide></div>")).toBe(true);
    // A reference to a space is one; in code it shows as written.
    expect(descriptionShowsAnything("&nbsp;")).toBe(false);
    // As the wizard reads them: HTML's spaces without their `;`, Markdown's only with it; a script's end or a comment in
    // an attribute is the tag's.
    expect(descriptionShowsAnything("<p>&nbsp</p>")).toBe(false);
    expect(descriptionShowsAnything("<p>&#160 &#x20</p>")).toBe(false);
    expect(descriptionShowsAnything("<p>&#000000032; &#x00000000a0;</p>")).toBe(false);
    // What HTML reads as text, tags and all, is words; the mark the server holds code by isn't.
    expect(descriptionShowsAnything("<div><textarea><b></b></textarea></div>")).toBe(true);
    expect(descriptionShowsAnything("<div><title>&nbsp;</title></div>")).toBe(false);
    expect(descriptionShowsAnything("<div><xmp>&nbsp;</xmp></div>")).toBe(true);
    expect(descriptionShowsAnything("<div><noscript><b></b></noscript></div>")).toBe(true);
    expect(descriptionShowsAnything("<div><iframe><b></b></iframe></div>")).toBe(true);
    expect(descriptionShowsAnything("<div><plaintext></div>")).toBe(true);
    expect(descriptionShowsAnything("<p>&#xE000;</p>")).toBe(false);
    for (const ended of [
      "<div><!-->Print flat.</div>",
      "<div><!--->Print flat.</div>",
      "<div><!-- a --!>Print flat.</div>",
      "<div><script></script foo>Print flat.</div>",
      '<div><style></style media=">">Print flat.</div>',
      "<div><title></title x>Print flat.</div>",
    ])
      expect(descriptionShowsAnything(ended)).toBe(true);
    expect(descriptionShowsAnything("&nbsp")).toBe(true);
    expect(descriptionShowsAnything('<div><script title="</script>"></script></div>')).toBe(false);
    expect(descriptionShowsAnything('<p title="<!--">Print flat.</p>')).toBe(true);
    expect(descriptionShowsAnything("&#160;&#x20; &ThickSpace;")).toBe(false);
    expect(descriptionShowsAnything("`&nbsp;`")).toBe(true);
    expect(descriptionShowsAnything("&#0;")).toBe(true);
  });

  it("leaves nothing of a description that's only pictures by definitions", () => {
    expect(descriptionMarkdown("![p][pic]\n\n[pic]: /api/i")).toBe("");
    expect(descriptionMarkdown("[pic]: /api/i\n\n![p][pic]\n")).toBe("");
    // With words left, the definition stays, though it shows nothing.
    expect(descriptionMarkdown("Words ![p][pic]\n\n[pic]: /api/i")).toBe("Words \n\n[pic]: /api/i");
  });

  it("finds a picture a link's label names by a definition", () => {
    expect(descriptionMarkdown("[![p][pic]](/api/x) words\n\n[pic]: /api/i")).toBe("words\n\n[pic]: /api/i");
    expect(descriptionMarkdown("[\\[x\\] ![p][pic]](https://e.com)\n\n[pic]: /api/i")).toBe(
      "[\\[x\\] ](https://e.com)\n\n[pic]: /api/i",
    );
  });

  it("keeps the escapes in a link's label as it takes a picture out of it", () => {
    expect(descriptionMarkdown("[\\[part\\] ![p](/api/i)](https://example.com)")).toBe(
      "[\\[part\\] ](https://example.com)",
    );
    expect(descriptionMarkdown("[\\[manual\\] `]`](/api/x)")).toBe("\\[manual\\] `]`");
  });

  it("takes out the picture itself, not the same words in code before it", () => {
    expect(descriptionMarkdown("`![own](/api/x)` and ![own](/api/x)")).toBe("`![own](/api/x)` and");
    expect(descriptionMarkdown("```\n![own](/api/x)\n```\n\n![own](/api/x)")).toBe("```\n![own](/api/x)\n```");
  });

  it("closes up only the lines a picture was on, never code's", () => {
    expect(descriptionMarkdown("```\nA\n\n\nB\n```\n\n![p](/api/i)\n\nEnd")).toBe("```\nA\n\n\nB\n```\n\nEnd");
    expect(descriptionMarkdown("Line one\n![a](/api/a)\nLine three")).toBe("Line one\nLine three");
    expect(descriptionMarkdown("Before\n\n\n\nAfter ![a](/api/a)")).toBe("Before\n\n\n\nAfter");
  });

  it("finds a picture in a quote, a list or a table", () => {
    expect(descriptionMarkdown("> quote\n> ![a](/api/a)\n> more")).toBe("> quote\n> more");
    expect(descriptionMarkdown("- one\n  ![a](/api/a)\n- ![b](/api/b)\n- three")).toBe("- one\n- three");
    expect(descriptionMarkdown("-\n  ![p](/api/i)\n  more\n- next")).toBe("-\n  more\n- next");
    expect(descriptionMarkdown("-\tone\n\t![p](/api/i)\n\tmore")).toBe("-\tone\n    more");
    expect(descriptionMarkdown("-     G28\n\n  ![p](/api/i)\n  more")).toBe("-     G28\n\n  more");
    expect(descriptionMarkdown("| a | b |\n|---|---|\n| x | ![c](/api/c) |")).toBe("| a | b |\n|---|---|\n| x |  |");
    expect(descriptionMarkdown("| a |\n|---|\n| x\\|y ![p](/api/i) |")).toBe("| a |\n|---|\n| x\\|y  |");
  });

  it("keeps raw HTML's words as text, as the model page shows them, but no markup and not code that shows it", () => {
    const text =
      'A <b>coin</b> <img src="/api/print/p1/images/i1">\n\n<div>\n<img src="/api/x">\n</div>\n\n`<img src="/api/x">`';
    expect(descriptionMarkdown(text)).toBe('A coin \n\n`<img src="/api/x">`');
    expect(descriptionMarkdown("<div>Print at 200°C.</div>\n\nEnjoy.")).toBe("Print at 200°C.\n\nEnjoy.");
    expect(descriptionMarkdown("<p>a &amp; *b* &lt;x&gt;</p>\n<script>alert(1)</script>")).toBe(
      "a \\& \\*b\\* \\<x\\>",
    );
    expect(descriptionMarkdown("<div>\n    indented\n</div>")).toBe("indented");
  });

  it("keeps raw HTML's blocks and lines apart, and none of its words starts a list, a rule or a heading", () => {
    expect(descriptionMarkdown("<p>Sand</p><p>Paint</p>")).toBe("Sand\n\nPaint");
    expect(descriptionMarkdown("<ul><li>one</li><li>two</li></ul>")).toBe("one\n\ntwo");
    // A tag in a line leaves a space, as a new line would end a heading or a table's row.
    expect(descriptionMarkdown("Sand<br>Paint and a <b>coin</b>.")).toBe("Sand Paint and a coin.");
    expect(descriptionMarkdown("# Title<br>more")).toBe("# Title more");
    expect(descriptionMarkdown("| a | b |\n| - | - |\n| x<br>y | z |")).toBe("| a | b |\n| - | - |\n| x y | z |");
    expect(descriptionMarkdown("<div>---</div>")).toBe("\\---");
    expect(descriptionMarkdown("<div>- one\n+ two\n1. three\n2) four\n===</div>")).toBe(
      "\\- one\n\\+ two\n1\\. three\n2\\) four\n\\===",
    );
  });

  it("keeps the indent of code it starts with", () => {
    expect(descriptionMarkdown("\n\n    G28\n    G1 X0\n\n")).toBe("    G28\n    G1 X0");
    expect(descriptionMarkdown("   Three spaces")).toBe("Three spaces");
  });
});
