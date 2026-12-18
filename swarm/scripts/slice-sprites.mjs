// Slices Pixel Agents character sheets (128x96: rows down/up/right, 8 frames of 16x32)
// into one PNG per frame, scaled with nearest-neighbour, plus a flipped copy of the right row for "left".
// Node built-ins only. Usage: node swarm/scripts/slice-sprites.mjs
// Reads mod/assets/sprites/sheet-N.png, writes mod/assets/sprites/c{N}-{d|u|r|l}-{frame}.png.
import fs from "node:fs";
import zlib from "node:zlib";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "../mod/assets/sprites");
const FW = 16, FH = 32, SCALE = 3;
const FRAMES = [0, 1, 2, 3, 4, 7]; // walk1-3, type1-2, seated
const ROWS = { d: 0, u: 1, r: 2 };

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

function decode(file) {
  const buf = fs.readFileSync(file);
  let p = 8, w = 0, h = 0; const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p), type = buf.toString("latin1", p + 4, p + 8);
    const data = buf.subarray(p + 8, p + 8 + len);
    if (type === "IHDR") {
      w = data.readUInt32BE(0); h = data.readUInt32BE(4);
      if (data[8] !== 8 || data[9] !== 6 || data[12] !== 0) throw new Error("need 8-bit RGBA non-interlaced PNG");
    } else if (type === "IDAT") idat.push(data);
    p += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat)), stride = w * 4, px = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const v = raw[y * (stride + 1) + 1 + x];
      const a = x >= 4 ? px[y * stride + x - 4] : 0, b = y ? px[(y - 1) * stride + x] : 0;
      const c = x >= 4 && y ? px[(y - 1) * stride + x - 4] : 0;
      let pr = 0;
      if (f === 1) pr = a; else if (f === 2) pr = b; else if (f === 3) pr = (a + b) >> 1;
      else if (f === 4) { const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      px[y * stride + x] = (v + pr) & 255;
    }
  }
  return { w, h, px };
}

function encode(w, h, px) {
  const chunk = (type, data) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0); out.write(type, 4, "latin1"); data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc(h * (w * 4 + 1));
  for (let y = 0; y < h; y++) px.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

function frame(sheet, row, col, flip) {
  const w = FW * SCALE, h = FH * SCALE, out = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let sx = Math.floor(x / SCALE); if (flip) sx = FW - 1 - sx;
    const s = ((row * FH + Math.floor(y / SCALE)) * sheet.w + col * FW + sx) * 4;
    sheet.px.copy(out, (y * w + x) * 4, s, s + 4);
  }
  return encode(w, h, out);
}

let n = 0;
for (let c = 0; fs.existsSync(`${dir}/sheet-${c}.png`); c++) {
  const sheet = decode(`${dir}/sheet-${c}.png`);
  for (const f of FRAMES) {
    for (const [d, row] of Object.entries(ROWS)) { fs.writeFileSync(`${dir}/c${c}-${d}-${f}.png`, frame(sheet, row, f, false)); n++; }
    fs.writeFileSync(`${dir}/c${c}-l-${f}.png`, frame(sheet, 2, f, true)); n++;
  }
}
console.log(`wrote ${n} frames`);
