// Draws the Guildmaster's office sprites (pixel art, 16 px grid, hard edges) into design/guild-hall-bento/custom-assets/.
// Run from a folder that has pngjs: node gen-keep-sprites.mjs <out-dir>
import fs from "node:fs";
import { PNG } from "pngjs";
const out = process.argv[2];
fs.mkdirSync(out, { recursive: true });
const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16), 255];
class Img {
  constructor(w, h) { this.w = w; this.h = h; this.d = new Uint8Array(w * h * 4); }
  px(x, y, c) { x = Math.round(x); y = Math.round(y); if (x < 0 || y < 0 || x >= this.w || y >= this.h) return; const v = hex(c); this.d.set(v, (y * this.w + x) * 4); }
  rect(x, y, w, h, c) { for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.px(x + i, y + j, c); }
  save(name) { const p = new PNG({ width: this.w, height: this.h }); p.data = Buffer.from(this.d); fs.writeFileSync(`${out}/${name}.png`, PNG.sync.write(p)); }
}
const OUT = "#100c0a";
const FONT = { 0: ["111", "101", "101", "101", "111"], 1: ["010", "110", "010", "010", "111"], 2: ["111", "001", "111", "100", "111"], 3: ["111", "001", "111", "001", "111"], 5: ["111", "100", "111", "001", "111"], 8: ["111", "101", "111", "101", "111"], ":": ["0", "1", "0", "1", "0"] };

// 1. slatted wall panel, 96x32: dark ceiling band, warm LED strip, vertical walnut slats, charcoal base
{
  const im = new Img(96, 32);
  const base = ["#8a5530", "#774a28", "#965f37", "#7e4f2c"];
  for (let x = 0; x < 96; x++) {
    const k = Math.floor(x / 6), m = x % 6;
    for (let y = 0; y < 32; y++) {
      let c;
      if (y < 8) c = "#1b1b1f";
      else if (y === 8) c = "#2a1a10";
      else if (y <= 10) c = y === 9 ? "#ffd08a" : "#ff9a3c"; // LED strip
      else if (y === 11) c = "#8a4a1c";
      else if (y < 29) {
        c = m === 0 ? "#1a120c" : m === 1 ? "#b57a48" : m === 5 ? "#3f240f" : base[k % 4];
        // warm wash under the LED strip: lighten the first rows with a checker dither
        if (y <= 16 && m > 1 && m < 5 && (x + y) % 2 === 0 && y <= 14 - (m === 3 ? 0 : 1)) c = "#92602f";
        // grain
        if (m > 1 && m < 5 && (y * 7 + k * 5) % 11 === 0) c = "#4d2c16";
      } else c = y === 29 ? "#3d3d44" : y === 30 ? "#2b2b30" : "#1b1b1f";
      im.px(x, y, c);
    }
  }
  im.rect(0, 8, 1, 21, OUT); im.rect(95, 8, 1, 21, OUT);
  im.save("slat-panel");
}
// 2. walnut desk 64x44 with curved ultrawide monitor (clock), desk mat, keyboard, mug, orange lamp
{
  const im = new Img(64, 44);
  // desk top (local y 16..36), front face (36..42), legs
  im.rect(0, 16, 64, 21, "#7a4a28");
  for (let y = 17; y < 36; y += 3) for (let x = (y * 5) % 9; x < 64; x += 9) im.rect(x, y, 5, 1, "#8c5a34");
  im.rect(0, 16, 64, 1, "#a2714a"); im.rect(0, 36, 64, 1, "#a2714a");
  im.rect(0, 37, 64, 5, "#4a2a16"); im.rect(0, 37, 64, 1, "#6b3f22"); im.rect(0, 41, 64, 1, OUT);
  im.rect(0, 16, 1, 26, OUT); im.rect(63, 16, 1, 26, OUT); im.rect(0, 16, 64, 1, OUT);
  im.rect(2, 41, 4, 3, "#2a1608"); im.rect(58, 41, 4, 3, "#2a1608");
  // desk mat
  im.rect(8, 21, 38, 14, "#25252a"); im.rect(8, 21, 38, 1, "#3a3a41"); im.rect(8, 34, 38, 1, "#17171a");
  // keyboard and mouse
  im.rect(14, 27, 22, 5, "#101012");
  for (let y = 28; y <= 30; y++) for (let x = 15; x < 35; x += 2) im.px(x, y, "#3d3d45");
  im.rect(40, 28, 3, 4, "#101012"); im.px(41, 29, "#3d3d45");
  // curved ultrawide monitor: bezel with a bowed top, screen, stand
  for (let x = 6; x <= 57; x++) {
    const t = ((x - 31.5) / 26) ** 2, top = Math.round(1 + t * 3), bot = Math.round(15 - t * 1);
    for (let y = top; y <= bot; y++) im.px(x, y, y === top || y === bot || x === 6 || x === 57 ? "#08080a" : "#15151a");
    for (let y = top + 2; y <= bot - 2; y++) if (x > 8 && x < 55) im.px(x, y, y < (top + bot) / 2 ? "#0e2a3c" : "#0a1c2a");
  }
  // screen content: clock 12:38 with a glow, side widgets
  const glow = "#2c8fb0", dig = "#9ff4ff";
  const txt = [["1", 12], ["2", 12], [":", 0], ["3", 12], ["8", 12]];
  let cx = 21;
  for (const [ch] of txt) { const g = FONT[ch]; if (ch !== ":") for (let r = 0; r < 5; r++) for (let c = 0; c < 3; c++) if (g[r][c] === "1") { im.px(cx + c, 6 + r, dig); } cx += ch === ":" ? 2 : 4; if (ch === ":") { im.px(cx - 2, 7, dig); im.px(cx - 2, 9, dig); } }
  im.rect(11, 6, 6, 1, glow); im.rect(11, 8, 4, 1, glow); im.rect(11, 10, 5, 1, "#1d5a73");
  im.rect(41, 6, 11, 1, "#1d5a73"); im.rect(41, 8, 7, 1, glow); im.rect(41, 10, 9, 1, "#1d5a73");
  im.rect(10, 13, 44, 1, "#164a60");
  im.rect(29, 15, 5, 5, "#17171a"); im.rect(24, 20, 15, 2, "#17171a"); im.rect(24, 20, 15, 1, "#2e2e35");
  // mug and orange lamp
  im.rect(2, 24, 4, 4, "#e8e0d2"); im.rect(2, 24, 4, 1, "#fff"); im.px(6, 25, "#e8e0d2"); im.px(6, 26, "#e8e0d2");
  im.rect(55, 31, 5, 2, "#2a1a10"); im.rect(57, 24, 1, 8, "#3a2a1a");
  for (let y = 19; y <= 25; y++) for (let x = 52; x <= 61; x++) { const w = (y - 19) * 0.6 + 2; if (Math.abs(x - 56.5) <= w) im.px(x, y, y < 21 ? "#ffc27a" : "#ff8a2a"); }
  im.rect(52, 25, 10, 1, "#a84a10");
  im.save("desk");
}
// 3. black ergonomic swivel chair, back view, 24x31
{
  const im = new Img(24, 31);
  const body = "#2e2e35", mesh = "#3c3c46", hl = "#72728a";
  // headrest
  im.rect(8, 0, 8, 6, body); im.rect(9, 0, 6, 1, hl); im.rect(8, 0, 1, 6, OUT); im.rect(15, 0, 1, 6, OUT); im.rect(9, 0, 6, 1, OUT);
  im.rect(9, 1, 6, 1, hl); im.rect(11, 6, 2, 2, "#17171a");
  // backrest with mesh
  im.rect(5, 8, 14, 15, mesh); im.rect(5, 8, 1, 15, OUT); im.rect(18, 8, 1, 15, OUT); im.rect(5, 8, 14, 1, OUT); im.rect(5, 22, 14, 1, OUT);
  for (let x = 7; x < 18; x += 2) im.rect(x, 9, 1, 13, "#34343b");
  for (let y = 11; y < 22; y += 3) im.rect(6, y, 12, 1, "#232328");
  im.rect(6, 9, 12, 1, hl); im.rect(6, 21, 12, 1, "#17171a");
  im.rect(11, 12, 2, 8, "#1a1a1e"); im.rect(17, 9, 1, 13, "#5a6a8a"); // lumbar spine, rim light
  // armrests
  for (const ax of [1, 19]) { im.rect(ax, 14, 4, 3, "#17171a"); im.rect(ax, 14, 4, 1, hl); im.rect(ax + 1, 17, 2, 6, "#17171a"); }
  im.rect(0, 14, 1, 3, OUT); im.rect(23, 14, 1, 3, OUT);
  // seat edge, gas lift, star base with wheels
  im.rect(5, 23, 14, 2, "#17171a"); im.rect(5, 23, 14, 1, "#2e2e35");
  im.rect(11, 25, 2, 3, "#6d6d78");
  const spokes = [[11, 28, 3, 29], [12, 28, 20, 29], [11, 28, 6, 30], [12, 28, 17, 30], [11, 28, 11, 30]];
  for (const [x0, y0, x1, y1] of spokes) { const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)); for (let i = 0; i <= n; i++) im.px(x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n, "#26262b"); }
  for (const [wx, wy] of [[2, 29], [20, 29], [5, 30], [17, 30], [11, 30]]) { im.rect(wx, wy, 2, 1, "#0a0a0c"); im.px(wx, wy - 1, "#4a4a54"); }
  im.save("chair");
}
// 4. round mirror 16x16, two posters 16x24, floating shelf with plant and orange lamp 64x16
{
  const im = new Img(16, 16);
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
    const d = Math.hypot(x - 7.5, y - 7.5);
    if (d <= 7.6) im.px(x, y, d > 6.4 ? "#100c0a" : d > 5.2 ? "#7a6240" : (x + y > 17 && x + y < 20) ? "#e6f1f7" : (x + y) % 9 === 0 ? "#c4d6e2" : "#93a9b9");
  }
  im.px(10, 4, "#ffb35a"); im.px(11, 4, "#ffb35a"); im.px(11, 5, "#ff8a2a");
  im.save("mirror");
  const A = new Img(16, 24);
  A.rect(0, 0, 16, 24, OUT); A.rect(1, 1, 14, 22, "#d9c9a2"); A.rect(2, 2, 12, 20, "#e8dcb8");
  for (let y = 4; y < 14; y++) for (let x = 4; x < 12; x++) if (Math.hypot(x - 7.5, y - 8.5) < 4) A.px(x, y, "#e0702a");
  A.rect(3, 15, 10, 2, "#2a2a2e"); A.rect(3, 18, 7, 1, "#2a2a2e"); A.rect(3, 20, 9, 1, "#8a8a8e");
  A.save("poster-a");
  const B = new Img(16, 24);
  B.rect(0, 0, 16, 24, OUT); B.rect(1, 1, 14, 22, "#1d1d22");
  B.rect(3, 3, 10, 1, "#e0702a"); B.rect(3, 5, 10, 1, "#e0702a");
  B.rect(3, 8, 10, 10, "#2c2c34"); for (let i = 0; i < 5; i++) B.rect(4 + i * 2, 17 - i * 2, 2, 1 + i * 2, "#d9c9a2");
  B.rect(3, 20, 8, 1, "#d9c9a2"); B.rect(3, 22, 5, 1, "#8a8a8e");
  B.save("poster-b");
  const S = new Img(44, 16);
  S.rect(0, 12, 44, 4, "#4a2a16"); S.rect(0, 12, 44, 1, "#a2714a"); S.rect(0, 15, 44, 1, OUT);
  // orange lamp
  S.rect(7, 10, 6, 2, "#3a2a1a");
  for (let y = 2; y < 10; y++) for (let x = 5; x < 15; x++) if (Math.hypot(x - 9.5, y - 6) < 4.6) S.px(x, y, Math.hypot(x - 8.5, y - 5) < 2.4 ? "#ffd08a" : "#ff8a2a");
  // trailing plant in a white pot
  S.rect(26, 7, 7, 5, "#e8e0d2"); S.rect(26, 7, 7, 1, "#fff"); S.rect(26, 11, 7, 1, "#b8b0a2");
  for (const [x, y, w, h] of [[24, 2, 4, 4], [30, 0, 4, 5], [33, 3, 4, 4], [22, 6, 3, 3], [36, 7, 3, 4], [37, 10, 2, 3]]) { S.rect(x, y, w, h, "#3f7a3a"); S.rect(x, y, w, 1, "#5aa04a"); }
  S.rect(28, 5, 1, 3, "#2d5a2c");
  S.save("shelf");
}
console.log("sprites written");
