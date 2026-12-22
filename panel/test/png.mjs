// Small PNGs for the shot tests: paint one from rectangles, read a pixel of one (8 bits, not interlaced).
import zlib from "node:zlib";

const crc = (b) => { const n = Buffer.alloc(4); n.writeUInt32BE(zlib.crc32(b) >>> 0); return n; };
const chunk = (type, data) => { const len = Buffer.alloc(4), body = Buffer.concat([Buffer.from(type), data]); len.writeUInt32BE(data.length); return Buffer.concat([len, body, crc(body)]); };

/** w x h pixels; rects: [x, y, w, h, "#rrggbb"], later ones on top. */
export function paint(w, h, rects) {
  const raw = Buffer.alloc((w * 3 + 1) * h), head = Buffer.alloc(13);
  for (const [x, y, rw, rh, c] of rects) for (let j = Math.max(0, y); j < Math.min(h, y + rh); j++) for (let i = Math.max(0, x); i < Math.min(w, x + rw); i++) raw.writeUIntBE(parseInt(c.slice(1), 16), j * (w * 3 + 1) + 1 + i * 3, 3);
  head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

/** {w, h, at(x, y) -> "#rrggbb", has("#rrggbb") -> how many pixels are within 24 of it}. */
export function read(png) {
  let w, h, type; const parts = [];
  for (let p = 8; p < png.length;) {
    const n = png.readUInt32BE(p), t = png.toString("latin1", p + 4, p + 8), d = png.subarray(p + 8, p + 8 + n);
    if (t === "IHDR") { w = d.readUInt32BE(0); h = d.readUInt32BE(4); type = d[9]; if (d[8] !== 8 || d[12]) throw new Error("png kind"); }
    if (t === "IDAT") parts.push(d);
    p += 12 + n;
  }
  const c = { 2: 3, 6: 4 }[type], row = w * c, raw = zlib.inflateSync(Buffer.concat(parts)), out = Buffer.alloc(row * h);
  for (let y = 0; y < h; y++) for (let i = 0; i < row; i++) {
    const f = raw[y * (row + 1)], a = i >= c ? out[y * row + i - c] : 0, b = y ? out[(y - 1) * row + i] : 0, d = i >= c && y ? out[(y - 1) * row + i - c] : 0;
    const p = a + b - d, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - d);
    out[y * row + i] = raw[y * (row + 1) + 1 + i] + [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : d][f];
  }
  const px = (x, y) => [0, 1, 2].map((k) => out[y * row + x * c + k]);
  return {
    w, h, at: (x, y) => "#" + px(x, y).map((v) => v.toString(16).padStart(2, "0")).join(""),
    has(hex) { const want = [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16)); let n = 0; for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (px(x, y).every((v, k) => Math.abs(v - want[k]) < 24)) n++; return n; },
  };
}
