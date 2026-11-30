import { describe, expect, it } from "vitest";
import { descriptionHtml } from "../src/services/publish/description";

// A model's Markdown description as the HTML a site's editor takes.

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
});
