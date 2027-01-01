// The test canvases, written into a temporary folder: one with a planted fault of each kind, and one that looks like
// it has faults and has none. Pictures are made here, so the repo holds no binary files.
import fs from "node:fs";
import path from "node:path";
import { encodePng } from "../../server/record.mjs";

export const page = (body, { css = "", vals, head = "" } = {}) => `<!doctype html>
<html><head><meta charset="utf-8"><script src="./support.js"></script>${head}</head><body>
<x-dc><style>
body{margin:0;font:16px/1.4 sans-serif;color:#111;background:#fff}
.root{position:relative;width:390px;height:844px;overflow:hidden;background:#fff}
button,input{font:inherit;color:#111;background:#eee;border:0;padding:0;margin:0}
button{width:120px;height:48px}
${css}</style><div class="root">${body}</div></x-dc>
${vals ? `<script type="application/json" data-dc-script>${JSON.stringify(vals)}</script>` : ""}
</body></html>`;

const phone = { w: 390, h: 844 };
export function writeCanvas(dir, boards, sizes = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const entries = {};
  Object.entries(boards).forEach(([name, html], i) => {
    fs.writeFileSync(path.join(dir, `${name}.dc.html`), html);
    entries[`${name}.dc.html`] = { x: i * 450, y: 0, ...phone, ...sizes[name] };
  });
  fs.writeFileSync(path.join(dir, "canvas.json"), JSON.stringify({ boards: entries }));
  const red = Buffer.alloc(40 * 40 * 4);
  for (let i = 0; i < red.length; i += 4) red.set([150, 40, 40, 255], i);
  fs.writeFileSync(path.join(dir, "photo.png"), encodePng(40, 40, red));
  fs.writeFileSync(path.join(dir, "shape.svg"), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#36c"/></svg>');
  fs.mkdirSync(path.join(dir, ".atelier", "versions"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".atelier", "versions", "old.txt"), "kept");
}

const SHARED = '<button style="width:30px;height:30px">x</button>';

/** One fault per board (three boards share one). EXPECTED names them all: nothing else may be reported. */
export const PLANTED = {
  Broken: page("<p>Cannot start</p>", { head: "<script>console.error('lamp is out')</script>" }),
  Never: page("").replace(/<x-dc>[\s\S]*<\/x-dc>/, "<x-dc></x-dc>"),
  Unfilled: page("<p>Hello {{ nobody }}</p>", { vals: {} }),
  Picture: page('<img src="gone.png" width="40" height="40" alt="Kite">'),
  Backdrop: page('<div class="b"></div>', { css: ".b{width:200px;height:60px;background-image:url(lost.png)}" }),
  Wide: page('<div class="m"><div style="width:600px;height:40px">Harbour</div></div>', { css: ".m{width:390px;height:700px;overflow:auto}" }),
  Clipped: page('<p style="margin-left:300px;white-space:nowrap;width:max-content">Lantern over the water</p>'),
  Spill: page('<div style="width:90px;white-space:nowrap">Extraordinarily long caption</div>'),
  // The fault only exists once the value is there: a check that doesn't wait misses it.
  Filled: page('<div style="width:100px;white-space:nowrap">{{ title }}</div>', { vals: { title: "A very long walking tour of the old town" } }),
  Short: page('<div style="width:120px;height:24px;overflow:hidden">one two three four five six seven eight nine ten</div>'),
  Small1: page(SHARED),
  Small2: page(SHARED),
  Small3: page(SHARED),
  Tapdiv: page('<div data-click style="width:30px;height:30px;background:#ddd">+</div>'),
  Faint: page('<p style="color:#999">Pale words</p>'),
  Fade: page('<p style="background:linear-gradient(90deg,#000,#fff);color:#fff;width:300px">Words across a long fade here</p>'),
  Photo: page('<div style="position:relative;width:200px;height:80px"><img src="photo.png" style="position:absolute;width:200px;height:80px" alt=""><p style="position:relative;color:#fff">Over the photo</p></div>'),
  Chart: page('<svg width="300" height="80"><text x="10" y="40" font-size="14" fill="#aaa">Pale chart label</text></svg>'),
  Beside: page('<div style="width:300px;height:80px;background:#fff url(photo.png) no-repeat right"><p style="margin:0;color:#a3a3a3">Faint next to the art</p></div>'),
  Cut: page('<div style="width:100px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">Seventeen paper boats</div>'),
};

/** [kind, the boards that have it, something the line says] */
export const EXPECTED = [
  ["text", ["Filled"], /A very long walking/],
  ["start", ["Never"], /did not start/],
  ["error", ["Broken"], /lamp is out/],
  ["error", ["Unfilled"], /never filled in.*nobody/],
  ["missing", ["Picture"], /gone\.png/],
  ["missing", ["Backdrop"], /lost\.png/],
  ["sideways", ["Wide"], /sideways/],
  ["sideways", ["Clipped"], /Lantern/],
  ["text", ["Spill"], /Extraordinarily/],
  ["text", ["Short"], /one two three/],
  ["button", ["Small1", "Small2", "Small3"], /30×30.*44.*and 2 more boards/],
  ["button", ["Tapdiv"], /30×30/],
  ["contrast", ["Faint"], /needs 4\.5.*Pale words/],
  ["contrast", ["Fade"], /needs 4\.5.*Words across/],
  ["contrast", ["Chart"], /needs 4\.5.*Pale chart label/],
  ["contrast", ["Beside"], /needs 4\.5.*Faint next to the art/],
  ["cut", ["Cut"], /Seventeen/],
];

/** Everything here looks like a fault to a simple rule and is none. */
export const CLEAN = {
  Hidden: page('<button style="display:none;width:9px">a</button><button style="visibility:hidden;width:9px">b</button><button style="opacity:0;width:9px">c</button><div inert><button style="width:20px;height:20px">d</button></div><span style="position:absolute;width:1px;height:1px;overflow:hidden;white-space:nowrap">read aloud only</span><p style="color:#999;display:none">gone</p>'),
  Sheet: page('<button style="width:30px;height:30px">under</button><p style="color:#eee">under the sheet</p><div style="position:absolute;inset:0;background:#fff"><p>The sheet on top</p></div>'),
  Offscreen: page('<div style="position:absolute;left:420px;top:100px"><button style="width:20px">x</button><p style="color:#ddd;width:40px;white-space:nowrap">next screen words</p></div><div style="height:0;overflow:hidden"><p style="color:#ddd">closed drawer</p></div>'),
  Inline: page('<p>Read <a href="#">the small print</a> before you go.</p>'),
  Labelled: page('<label style="display:block;width:300px;height:52px">Find <input style="width:200px;height:20px"></label>'),
  Padded: page('<div style="padding:40px"><button class="i">i</button></div>', { css: '.i{width:24px;height:24px;position:relative}.i::after{content:"";position:absolute;inset:-12px}' }),
  Nested: page('<button><span data-click style="display:inline-block;width:10px;height:10px">›</span> Next</button>'),
  Disabled: page('<button disabled style="width:20px;height:20px;color:#ccc">x</button>'),
  Strip: page('<div style="display:flex;overflow-x:auto;width:390px;height:80px;gap:8px">' + '<button style="flex:none">Chip</button>'.repeat(8) + "</div>"),
  Scrolls: page('<div style="height:200px;overflow:auto"><div style="height:600px"><p>first</p><p style="margin-top:400px">last, far down</p><button>End</button></div></div><div style="width:200px;overflow-x:auto;white-space:nowrap">a line that runs on and on past the side of its box</div>'),
  Moving: page('<div class="in"><button>Go</button></div><div class="spin">•</div><p class="pulse">Breathing</p>', { css: ".in{animation:in .4s both}@keyframes in{from{transform:translateX(500px)}}.spin{animation:spin 1s linear infinite;width:20px}@keyframes spin{to{transform:rotate(1turn)}}.pulse{animation:pulse 1s infinite}@keyframes pulse{50%{opacity:.1}}" }),
  Backdrop: page('<div data-click style="position:absolute;inset:0;background:#00000010"><button style="margin:40px">Close</button></div>'),
  Tight: page('<div style="font-size:40px;line-height:1;width:max-content">Tagging</div><div style="border-radius:99px;background:#063;color:#fff;padding:0 14px;width:max-content;line-height:30px">Pill</div><p style="text-decoration:underline;letter-spacing:2px">Underlined and spaced</p><div style="background:#000;color:#fff;font-size:24px">Large and clear</div>'),
  Colours: page('<p style="background:linear-gradient(90deg,#000,#223);color:#fff">On a dark fade</p><p style="color:oklch(20% 0 0)">Other colour space</p><p style="font-size:28px;color:#888">Large grey is fine at 3</p><p style="color:#fff;background:#fff;position:relative;z-index:0"><span style="position:relative">{{ greeting }}</span></p>'.replace('background:#fff;position', "background:#153;position"), { vals: { greeting: "Good morning" } }),
  Overlay: page('<p>Plain words</p><div style="position:absolute;inset:0;pointer-events:none;background:linear-gradient(#fff0 80%,#fff)"></div>'),
  Veil: page('<img src="photo.png" style="position:absolute;width:390px;height:200px" alt=""><div style="position:relative;height:200px;background:linear-gradient(#fff,#eef)"><p style="margin:0">On a solid fade over a photo</p></div>'),
  Diagram: page('<svg width="300" height="120"><rect width="300" height="60" fill="#14315c"/><text x="10" y="35" fill="#fff">White on the dark bar</text><text x="10" y="90">Black <tspan fill="#222">and nearly black</tspan></text><g transform="scale(2)"><text x="5" y="55" font-size="13" fill="#888">Big on screen</text></g></svg>'),
  Card: page('<div style="width:300px;height:80px;background:#fff url(photo.png) no-repeat right"><p style="margin:0">Dark next to the art</p></div>'),
  Art: page('<img src="shape.svg" width="40" height="40" alt=""><div style="width:60px;height:60px;background-image:url(photo.png)"></div><p>Below the art</p>'),
  List: page('<div style="height:760px;overflow:hidden">' + "<p>A row of the list</p>".repeat(30) + "</div>"),
  Desktop: page('<button style="width:28px;height:28px">ok</button>', { css: ".root{width:1280px;height:800px}" }),
};
export const CLEAN_SIZES = { Desktop: { w: 1280, h: 800 } };

// ---------- one canvas for each gap the first test of the check found ----------

const field = (more) => `<input style="width:300px;height:48px;background:#fff;${more}`;

/** What a style rule says of a ::placeholder or a ::before is what is measured, not what the element itself says. */
export const PSEUDO = {
  Hint: page(field('" class="h" placeholder="Pale hint">'), { css: ".h::placeholder{color:#ccc;opacity:1}" }),
  Thinned: page(field('" class="h" placeholder="Hint made thin">'), { css: ".h::placeholder{color:#222;opacity:.25}" }),
  Readable: page(field('color:#ccc" class="h" placeholder="Dark hint">'), { css: ".h::placeholder{color:#222;opacity:1}" }),
  Before: page('<div class="p" style="position:relative;width:200px;height:80px"><p style="position:relative;color:#888;margin:0">Over a picture in before</p></div>', { css: '.p::before{content:"";position:absolute;inset:0;background:url(photo.png)}' }),
};

// A page that itself scrolls: nothing on the way up cuts it off.
const loose = ".root{overflow:visible}";
export const PAGE_SIDEWAYS = {
  Block: page('<div style="width:600px;height:60px;background:#9cf"></div>', { css: loose }),
  Picture: page('<img src="shape.svg" style="width:700px;height:60px" alt="">', { css: loose }),
  Button: page('<button style="width:640px;height:60px;text-align:left">Wide button</button>', { css: loose }),
  Held: page('<div style="width:600px;height:60px;background:#9cf"></div>', { css: loose + "html{overflow-x:hidden}" }),
};

const BELOW = '<div style="height:1000px"></div><button style="width:20px;height:20px">dg</button>'
  + '<p style="color:#ccc">Pale far down</p><p style="background:#000;color:#fff">Light on black far down</p>'
  + '<div style="position:relative;width:200px;height:80px"><img src="photo.png" style="position:absolute;width:200px;height:80px" alt=""><p style="position:relative;color:#fff">Over a photo far down</p></div>'
  + '<div style="width:90px;white-space:nowrap">Extraordinarily long caption</div>';
const grows = ".root{overflow:visible;height:auto;min-height:844px}";
export const BELOW_FOLD = {
  Grows: page(BELOW, { css: grows }),
  // Nobody can scroll there.
  Locked: page(BELOW, { css: grows + "html,body{overflow:hidden;height:844px}" }),
};

/** elsewhere: the origin of another server, where only here.png is found. */
export const OTHER_ORIGIN = (elsewhere) => ({
  Css: page('<div class="a"></div><div class="b"></div><div class="c"></div>', {
    css: `.a{width:200px;height:60px;background-image:url(${elsewhere}/gone.png)}.b{width:200px;height:60px;background-image:url(${elsewhere}/here.png)}`
      + `.c{position:relative;width:200px;height:60px}.c::before{content:"";position:absolute;inset:0;background-image:url(${elsewhere}/gone-too.png)}`,
  }),
});

const pale = (size, colour, words) => page(`<p style="line-height:40px;font-size:${size}px;color:${colour}">${words}</p>`);
const box = (w, h, name) => page(`<button style="width:${w}px;height:${h}px">${name}</button>`, { css: "" });
const wide = (w, side, name) => page(`<button style="width:${side}px;height:${side}px">${name}</button>`, { css: `.root{width:${w}px;height:800px}` });
/** One just under each limit (Bad) and one just over it (Ok). */
export const LIMITS = {
  C45Bad: pale(16, "#777777", "Normal 4.48"), C45Ok: pale(16, "#767676", "Normal 4.54"),
  C3Bad: pale(24, "#959595", "Large 2.99"), C3Ok: pale(24, "#949494", "Large 3.03"),
  W43Bad: box(43, 60, "w"), H43Bad: box(60, 43, "h"), P44Ok: box(44, 44, "k"),
  D23Bad: wide(1280, 23, "d"), D24Ok: wide(1280, 24, "e"),
  T1100Bad: wide(1100, 40, "f"), T1101Ok: wide(1101, 40, "g"),
};
export const LIMIT_SIZES = { D23Bad: { w: 1280, h: 800 }, D24Ok: { w: 1280, h: 800 }, T1100Bad: { w: 1100, h: 800 }, T1101Ok: { w: 1101, h: 800 } };

const whole = "width:390px;height:844px;display:block";
export const PICTURES = {
  Shot: page(`<img src="photo.png" style="${whole}" alt="">`),
  Drawing: page(`<svg viewBox="0 0 10 10" style="${whole}"><rect width="10" height="10" fill="#36c"/></svg>`),
  Painted: page(`<div style="${whole};background:url(photo.png)"></div>`),
  Captioned: page(`<img src="photo.png" style="width:390px;height:700px;display:block" alt=""><p>A caption</p>`),
  Tapped: page(`<img src="photo.png" style="${whole}" alt=""><button style="position:absolute;left:10px;top:10px;width:60px;height:60px;background:transparent"></button>`),
  Shapes: page('<div style="width:200px;height:200px;background:#36c"></div>'),
};

const tiny = "width:24px;height:24px;background:#ddd";
export const PRESSES = {
  Down: page(`<div data-down style="${tiny}">p</div>`),
  Tab: page(`<div tabindex="0" style="${tiny}">t</div>`),
  NotTab: page(`<div tabindex="-1" style="${tiny}">n</div>`),
  Menu: page('<nav style="padding:20px"><a href="#a">Home</a> <a href="#b">Shop</a></nav>'),
  Sentence: page('<p>Read <a href="#a">the terms</a> and <a href="#b">the rules</a>.</p>'),
};

export const SEE_THROUGH = {
  Veiled: page('<p>Dark words under a veil</p><div style="position:absolute;inset:0;background:rgba(255,255,255,.85);pointer-events:none"></div>'),
};

export const SVG_PICTURE = {
  Inside: page('<svg width="100" height="100"><image href="gone-in-svg.png" width="100" height="100"></image></svg>'),
};

// Only the very top of a line shows: too little to measure, and the rest of the board still has to be.
export const SLIVER = {
  Sliver: page('<p style="color:#999">Pale words</p><div style="height:24px;overflow:hidden"><p style="margin:0;padding-top:20px;font-size:30px;line-height:40px">Nearly all gone</p></div>'),
};

// ---------- what the new rules must not hide ----------

const framed = (outer, inner) => page(`<div ${outer} style="width:200px;height:100px;background:#ddd"><div ${inner} style="width:24px;height:24px;background:#999">r</div></div>`);
export const FRAMED = {
  Tabbed: framed('tabindex="0"', 'role="button"'),
  Dragged: framed("data-down", 'role="button"'),
  // A part that only counts by the newer signs still belongs to a press area of that kind.
  Soft: framed("data-down", 'tabindex="0"'),
};

/** After the first pair is scrolled to, the second lands under the bar, and can be scrolled on. */
export const BAR = {
  Barred: page('<div style="height:1500px"></div><button style="width:20px;height:20px">a1</button><p style="color:#ccc;margin:0">Pale one</p>'
    + '<div style="height:280px"></div><button style="width:20px;height:20px">b2</button><p style="color:#bbb;margin:0">Pale two</p>'
    + '<div style="height:900px"></div><div style="position:fixed;left:0;bottom:0;width:390px;height:160px;background:#fff"></div>', { css: grows }),
};

/** Scrolling to the right never brings what starts left of the page. */
export const BEFORE_THE_EDGE = {
  Both: page('<div style="width:600px;height:20px;background:#9cf"></div><p style="margin:0 0 0 -30px;white-space:nowrap">Starts before the edge</p>', { css: loose }),
};

const many = (n, css) => Array.from({ length: n }, (_, i) => `<span style="${css}">w${i}</span>`).join("");
const small = "display:block;width:36px;height:18px;font-size:12px;line-height:18px";
/** Lots of text that can't be measured, cut off for good or behind a layer: it may not cost the board its check. */
export const DENSE = {
  Cut: page(`<p style="color:#999">Pale words</p><div style="height:700px;overflow:hidden"><div style="height:900px"></div>${many(1200, small)}</div>`),
  Behind: page(`${many(1200, small)}<div style="position:absolute;inset:0;background:rgba(0,0,0,.4)"></div>`, { css: grows }),
};

// ---------- faults and refusals that only a test on a board of its own notices ----------

const runs = (words, js) => page(`<p>${words}</p>`, { head: `<script>${js}</script>` });
// Said on the console, so that the report holds what the board got.
const tries = (words, js) => runs(words, `addEventListener('load', () => { ${js} })`);
// The check sets window.__check on every board it reads.
const reading = (words, then) => runs(words, `Object.defineProperty(window, '__check', { set() { ${then} } })`);

/** Each board with the only lines it may give; pixel counts read N. The board that hangs is not first: the first runs alone. */
export const ONE_EACH = {
  Good: [page('<button style="width:20px;height:20px">a</button>'), ['small button  button "a" is 20×20, needs 44']],
  Hang: [reading("Never done", "for (;;) {}"), []],
  Bad: [reading("Not readable", "throw new Error('this one cannot be read')"), []],
  Thrown: [runs("Throws", "throw new Error('thrown while loading')"), ["script error  Uncaught Error: thrown while loading"]],
  Rejected: [runs("Rejects", "Promise.reject(new Error('never caught'))"), ["script error  unhandledrejection: Error: never caught"]],
  Tall: [page('<div style="width:300px;height:24px">one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen</div>'),
    ['text doesn\'t fit  div "one two three four five six seven eight " by N px']],
  Sideways: [page('<div style="width:120px;overflow:hidden"><div style="width:300px;white-space:nowrap">A caption far too long for its box</div></div>'),
    ['text doesn\'t fit  div "A caption far too long for its box" by N px']],
  Below: [page('<div style="width:300px;height:30px;overflow:hidden"><p style="margin:0">First line</p><p style="margin:0">Second line cut away</p></div>'),
    ['text doesn\'t fit  p "Second line cut away" by N px']],
  Hidden: [tries("Asks for a hidden file", "fetch('.atelier/versions/old.txt').then((r) => console.error('hidden file: ' + r.status))"), ["script error  hidden file: 404"]],
  Outside: [tries("Asks past the canvas", "fetch('link.txt').then((r) => console.error('file outside: ' + r.status))"), ["script error  file outside: 404"]],
  Writes: [tries("Tries to write", "(async () => { for (const method of ['PUT', 'POST', 'DELETE']) console.error(method + ' ' + (await fetch('shape.svg', { method })).status); })()"),
    ["script error  DELETE 405", "script error  POST 405", "script error  PUT 405"]],
  Host: [tries("Uses another name", "const i = new Image(); i.onload = () => console.error('another host name: served'); i.onerror = () => console.error('another host name: refused'); i.src = 'http://localhost:' + location.port + location.pathname.replace(/[^/]+$/, '') + 'photo.png'"),
    ["script error  another host name: refused"]],
};
