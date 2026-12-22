import { test } from "node:test";
import assert from "node:assert/strict";
import { splitImages } from "../../host/mdimages.ts";
import { splitBlocks } from "../../host/blocks.ts";

/** A block as one line: `img:<src>|<alt>`, `code`, or the markdown. */
const show = (text: string, streaming = false) =>
  splitBlocks(text, streaming).map((b) => (b.type === "image" ? `img:${b.src}|${b.alt}` : b.type === "markdown" ? b.text : b.type));

test("images in a reply are blocks of their own, where they were written", () => {
  assert.deepEqual(show("Before\n\n![The rooms](/a/rooms.png)\n\nAfter"), ["Before", "img:/a/rooms.png|The rooms", "After"]);
  assert.deepEqual(show("See ![one](a.png) and ![two](b.png \"T\") here."), ["See", "img:a.png|one", "and", "img:b.png|two", "here."]);
  assert.deepEqual(show("![](a.png)![](b.png)."), ["img:a.png|", "img:b.png|"]);
  assert.deepEqual(show("**![a](a.png)**\ntext"), ["img:a.png|a", "\ntext".trim()]);
});

test("paths: spaces, brackets, <…>, titles, escapes, file:// and ~", () => {
  for (const [md, src] of [
    ["![x](/Users/me/My Pictures/Shot 1.png)", "/Users/me/My Pictures/Shot 1.png"],
    ["![x](/a/Shot (1).png)", "/a/Shot (1).png"],
    ["![x](</a/b c.png>)", "/a/b c.png"],
    ["![x](</a/b c.png> 'title')", "/a/b c.png"],
    ["![x](/a/b c.png \"title\")", "/a/b c.png"],
    ["![x](a\\(1\\).png)", "a(1).png"],
    ["![x](~/a.png)", "~/a.png"],
    ["![x](file:///a/b%20c.png)", "file:///a/b%20c.png"],
    ["![x [y] z](a.png)", "a.png"],
  ] as const) {
    const [b] = splitBlocks(md, false);
    assert.equal(b!.type === "image" && b!.src, src, md);
  }
});

test("image syntax in code stays text", () => {
  for (const md of [
    "Write `![a](a.png)` for it",
    "Write ``x ` ![a](a.png)`` for it",
    "A span `over\n![a](a.png) lines` too",
    "Text\n\n    ![a](a.png)\n\n    more",
    "\\![a](a.png)",
    "!\\[a](a.png)",
  ]) assert.deepEqual(show(md), [md]);
  // Not images either, but not code: escaped, so they read the same and no view can load them.
  assert.deepEqual(show("![a] (a.png)"), ["!\\[a] (a.png)"]);
  assert.deepEqual(show("![a]()"), ["!\\[a]()"]);
  assert.deepEqual(show("```md\n![a](a.png)\n```"), ["code"]);
  assert.deepEqual(show("- item\n\n  ```\n  ![a](a.png)\n  ```"), ["- item", "code"]);
  assert.deepEqual(show("A stray ` tick\n\n![a](a.png)"), ["A stray ` tick", "img:a.png|a"]);
  assert.deepEqual(show("- a stray ` tick\n- ![a](a.png)\n- and ` another"), ["- a stray ` tick", "img:a.png|a", "- and ` another"]);
});

test("a web picture is a link in the text, never an image", () => {
  assert.deepEqual(show("See ![The logo](https://x.test/logo.png \"t\") here"), ["See [The logo](https://x.test/logo.png) here"]);
  assert.deepEqual(show("![](HTTP://x.test/a/logo.png?s=1)"), ["[logo.png](HTTP://x.test/a/logo.png?s=1)"]);
  assert.deepEqual(show("[![CI](https://x.test/b.svg)](https://x.test/run)"), ["[CI](https://x.test/run)"]);
});

test("no other way to name a web picture is left for the view to load", () => {
  const web = "http://x.example/a.png";
  const text = (s: string) => splitImages(s.split("\n").map((t) => ({ text: t, code: false, sure: false, col: -1 })), false).map((p) => p.text).join("\n");
  for (const s of [`![a][r]\n\n[r]: ${web}`, `![r][]\n\n[r]: ${web}`, `![r]\n\n[r]: ${web}`, `Hi <img src="${web}">`, `<IMG src=${web}>`, `<picture><source srcset="${web}"></picture>`, `[![a][r]](/tmp/b.png)\n\n[r]: ${web}`,
    `![![a][r]](/tmp/b.png)\n\n[r]: ${web}`, "![".repeat(3000) + `a](${web})`]) {
    const out = text(s);
    assert.ok(!/(?<!\\)!\[/.test(out), `an image is left in: ${out.slice(0, 200)}`);
    assert.ok(!/(?<!\\)<(?:img|picture|source)/i.test(out), out);
  }
  for (const code of ["`![a][r]` and `<img>`", "`Vec<u8>` and `git checkout <branch>`"]) assert.equal(text(code), code, "code is copied as written");
  assert.equal(text("a < b, x <y and wow!"), "a < b, x <y and wow!");
});

test("a web picture can't hide where a view reads the text another way", () => {
  // Each of these left a picture in the text for a CommonMark parser (commonmark, micromark) to load.
  for (const md of [
    "!![a](http://e/x)",
    "`a\n> ![x](http://e/x)`",
    "`a\n---\n![x](http://e/x)`",
    "`a\n-\t![x](http://e/x)`",
    "# `a\n![x](http://e/x) `",
    "- a\nlazy\n\n    ![x](http://e/x)",
    "http://e/x` ![x](http://e/x)`",
    "<```](\n|-|`<div>```![a`b](http://e/x) ",
    "<div>\\<img src=\"http://e/x\">",
    "a | b\n-|-\n`c | ![x](http://e/x)`",
    "`a\n![q ![x](http://e/x)](b.png)`",
    "`a\r\r![x](http://e/x)`",
    "a\n\u00a0\n    ![x](http://e/x)",
    "- - a\n\n      ![x](http://e/x)",
    "[^1]: a\n\n    ![x](http://e/x)\n\nb[^1]",
    "![l](/a.png)- 1. a\n\n      ![x](http://e/x)",
    `http://e/${"a".repeat(300)}\` ![x](http://e/x)\``,
    "a | b\n-|-\n![q](http://e/|![x](http://e/x)) | c",
    "a | b\n-|-\n![q](<http://e/|![x](http://e/x)>) | c",
    "[a](b \"`\") `![x](http://e/x)`",
    "[a](<b`>) `![x](http://e/x)`",
    "<!-- a\n\n    <img src=\"http://e/x\">",
  ]) {
    const left = show(md).join("\n");
    assert.ok(!/(?<!\\)!\[[^\]]*\]\(http|<img/.test(left), `${JSON.stringify(md)} -> ${JSON.stringify(left)}`);
  }
  assert.deepEqual(show("![`](http://e/a) `![x](http://e/x)`"), ["[\\`](http://e/a) `![x](http://e/x)`"], "the label's backtick can't pair with the code's");
  assert.ok(!show("![](http://e/a%0A%0Ab)").join().includes("\n"), "a name can't bring a line break");
  assert.deepEqual(show("[a](b) `![c](c.png)` and ![l](l.png) `d`"), ["[a](b) `![c](c.png)` and", "img:l.png|l", "`d`"], "a local one in code after a link is code");
  assert.deepEqual(show("Text\n\n    ![x](http://e/x)"), ["Text\n\n    ![x](http://e/x)"], "indented code stays as written");
  assert.deepEqual(show("Wow!![a](http://e/x)"), ["Wow\\![a](http://e/x)"]);
  assert.deepEqual(show("Use `<img src=\"http://e/x\">` or `![x](http://e/x)`"), ["Use `<img src=\"http://e/x\">` or `![x](http://e/x)`"], "plain code stays as written");
});

test("while code is being written, a picture in it waits for the code to end", () => {
  for (const md of ["Use `![x](http://e/x)` here", "Use `<img src=\"http://e/x\">` here", "``a\n![x](http://e/x)``"]) {
    for (let n = 1; n < md.length; n++) {
      if (md.slice(0, n).replace(/^[^`]*(`+)[^`]*\1/, "").length < n) continue; // the code has ended
      assert.ok(!/!\[|<img/.test(show(md.slice(0, n), true).join("\n")), JSON.stringify(md.slice(0, n)));
    }
  }
  assert.deepEqual(show("Use `![x](http://e/x)` here", true), ["Use `![x](http://e/x)` here"]);
  assert.deepEqual(show("Use `npm run <x", true), ["Use `npm run "]);
});

test("lists, quotes, headings and tables around an image keep their text", () => {
  assert.deepEqual(show("1. First\n\n   ![a](a.png)\n\n   more\n\n2. Second"), ["1. First", "img:a.png|a", "more\n\n2. Second"]);
  assert.deepEqual(show("- ![a](a.png)\n- ![b](b.png) caption\n- [ ] ![c](c.png)"), ["img:a.png|a", "img:b.png|b", "caption", "img:c.png|c"]);
  assert.deepEqual(show("- one ![a](a.png)\n- two"), ["- one", "img:a.png|a", "- two"]);
  assert.deepEqual(show("> said\n> ![a](a.png) so\n> there"), ["> said", "img:a.png|a", "> so\n> there"]);
  assert.deepEqual(show("## ![a](a.png)\ntext"), ["img:a.png|a", "text"]);
  assert.deepEqual(show("| a | b |\n|---|---|\n| 1 | ![x](x.png) |\n| 2 | ![y](/y z.png) |\n\nEnd"),
    ["| a | b |\n|---|---|\n| 1 | [x](x.png) |\n| 2 | [y](</y z.png>) |", "img:x.png|x", "img:/y z.png|y", "End"]);
  assert.deepEqual(show("[![small](s.png)](big.png)"), ["img:s.png|small", "[big.png](big.png)"]);
});

test("a block's `end` is where its image ends in the text", () => {
  const text = "A\r\n\r\n```\nx\n```\nSee\n![a](a.png) and ![b](b.png)";
  const flat = text.replace(/\r\n/g, "\n");
  for (const b of splitBlocks(text, false)) if (b.type === "image") assert.ok(flat.slice(0, b.end).endsWith(`![${b.alt}](${b.src})`));
});

test("while streaming, a half-written image is held back, and no text shown is taken away again", () => {
  const text = "Look: ![The rooms](/a/My rooms (1).png \"t\") and `![code](x.png)` and [![s](s.png)](big.png)\n\n- item ![w](https://x.test/w.png)\n\nWell! Done ![z](z.png)";
  let shown = "";
  for (let n = 1; n <= text.length; n++) {
    const now = show(text.slice(0, n), true);
    const prose = now.filter((x) => !x.startsWith("img:")).join("\n");
    assert.ok(!/!\[|\[!/.test(prose.replace(/`[^`]*(`|$)/g, "")), `raw image syntax at ${n}: ${JSON.stringify(now)}`);
    for (const x of now) if (x.startsWith("img:")) assert.match(x, /^img:(\/a\/My rooms \(1\)\.png|s\.png|z\.png)\|/);
    shown = prose;
  }
  assert.deepEqual(show(text, true), show(text), "the end of the stream changes nothing");
  assert.ok(shown.includes("Well! Done"));
  assert.deepEqual(show("Text ![never closed", true), ["Text "]);
  assert.deepEqual(show("Text ![never closed"), ["Text !\\[never closed"]);
  assert.deepEqual(show("Done!", true), ["Done!"]);
});

test("at most 20 pictures are drawn, the rest are links; hostile text is read fast", () => {
  const many = splitBlocks(Array.from({ length: 25 }, (_, i) => `![p${i}](p${i}.png)`).join("\n\n"), false);
  assert.equal(many.filter((b) => b.type === "image").length, 20);
  assert.match(many.filter((b) => b.type === "markdown").map((b) => b.type === "markdown" && b.text).join("\n"), /\[p24\]\(p24\.png\)/);
  const cpu = () => process.cpuUsage().user / 1000; // not the clock: a busy machine isn't a slow scanner
  const t0 = cpu();
  for (const bit of ["![", "![](", "[![", "`![`` ", "![](data:", "![a](x ", "(".repeat(50), "- ![](a.png)\n", "\n    ![a](a.png)"]) splitBlocks(bit.repeat(Math.floor((256 * 1024) / bit.length)), true);
  assert.ok(cpu() - t0 < 1500, `took ${Math.round(cpu() - t0)} ms`);
});
